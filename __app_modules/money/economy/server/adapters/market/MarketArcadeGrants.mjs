/**
 * The economy side of the arcade's IArcadeGameTimeGrant port (spec §7):
 * "this session may play N ms, for this person". The arcade meter observes
 * play (RetroArch on a kiosk: CPU-confirmed foreground) and its enforcer
 * warns and stops; the market prices and settles.
 *
 * A session finds its market grant by device:
 *  1. an open market grant on the device (the same paid sitting continues
 *     across a game switch: offsets keep its played time cumulative);
 *  2. otherwise a remote-start the child confirmed at the reader for this
 *     device (bank → "play on the living-room TV") opens one now;
 *  3. an admin's session is unlimited;
 *  4. otherwise the session is unpaid → `market.arcade.unpaid`
 *     ('stop' = 0 ms granted, the restrictive fallback; 'allow' = not enforced).
 * A self-metered grant (the browser emulator reports its own play to the
 * market) returns unlimited here so the arcade enforcer stays out of it.
 */
export class MarketArcadeGrants {
  #market; #intents; #getConfig; #isAdmin; #logger;
  #offsets = new Map(); // arcade session id → { grantId, offsetMs }

  constructor({ market, intents, getConfig, isAdmin = async () => false, logger = null }) {
    this.#market = market; this.#intents = intents; this.#getConfig = getConfig; this.#isAdmin = isAdmin; this.#logger = logger;
  }

  #cfg() { return this.#getConfig().config; }
  #product() { return this.#cfg().arcade?.product || 'game-time'; }
  #ladder() { return (this.#cfg().metered.warnings || []).map((w) => w.remaining_ms).filter(Number.isFinite); }

  /** A remote-start confirmed at the reader for this device in the last 15 minutes. */
  #armedFor(deviceId, product) {
    return Object.values(this.#intents.intents()).find((i) => i.action === 'remote-start' && i.state === 'done' && !i.redeemed
      && i.details?.device === deviceId && (i.details?.product || product) === product
      && this.#market.ledger.now() - Date.parse(i.createdAt) < 15 * 60000) || null;
  }

  async #grantFor(session) {
    const product = this.#product();
    const open = this.#market.openGrants({ product }).find((g) => g.device === session.deviceId);
    if (open) return open;
    const armed = this.#armedFor(session.deviceId, product);
    if (!armed) return null;
    await this.#intents.redeemStartCode({ code: armed.code, device: session.deviceId });
    const { grant } = await this.#market.openGrant({ product, device: session.deviceId, consumer: 'arcade', participants: [armed.owner], openedBy: { kind: 'remote-start', intent: armed.id }, sessionRef: session.id });
    this.#logger?.info?.('economy.arcade.grant-opened', { device: session.deviceId, person: armed.owner, session: session.id });
    return grant;
  }

  async forSession(session) {
    const { valid, config } = this.#getConfig();
    if (!valid || config.mode !== 'live') return null; // market not selling: the arcade's own grants are not ours to answer
    if (session.userId && await this.#isAdmin(session.userId)) return { grantedMs: null, grantRef: 'admin' };
    const g = await this.#grantFor(session);
    if (!g) {
      const unpaid = config.arcade?.unpaid ?? 'stop';
      return unpaid === 'allow' ? null : { grantedMs: 0, grantRef: 'unpaid', ladderMs: this.#ladder() };
    }
    if (g.unlimited || g.meter === 'self') return { grantedMs: null, grantRef: g.id };
    let o = this.#offsets.get(session.id);
    if (!o || o.grantId !== g.id) {
      const prior = Math.max(...g.participants.map((p) => p.playedMs || 0), 0);
      o = { grantId: g.id, offsetMs: prior };
      this.#offsets.set(session.id, o);
    }
    const r = await this.#market.reportUsage(g.id, { observedPlayingMs: o.offsetMs + (session.playedMs || 0) });
    const remaining = r.remainingMs ?? 0;
    return { grantedMs: (session.playedMs || 0) + remaining, grantRef: g.id, userId: g.host, ladderMs: this.#ladder() };
  }

  /**
   * May play START on this device? Answered before a game is launched, with
   * no side effects (the grant opens when play is observed, as above).
   * null: not the market's call (market not live, or unpaid play allowed).
   * Otherwise { allowed, via } — via: 'grant' (open paid or family time on the
   * device), 'remote-start' (a child sent their time here), 'admin' — or
   * { allowed: false, reason: 'no_play_time' }.
   */
  async mayStart({ deviceId, userId = null } = {}) {
    const { valid, config } = this.#getConfig();
    if (!valid || config.mode !== 'live') return null;
    if ((config.arcade?.unpaid ?? 'stop') === 'allow') return null;
    if (userId && await this.#isAdmin(userId)) return { allowed: true, via: 'admin' };
    const product = this.#product();
    if (this.#market.openGrants({ product }).some((g) => g.device === deviceId)) return { allowed: true, via: 'grant' };
    if (this.#armedFor(deviceId, product)) return { allowed: true, via: 'remote-start' };
    return { allowed: false, reason: 'no_play_time' };
  }

  /** The arcade session ended (game closed, switched, or expired). */
  async sessionEnded(session, { reason = 'ended' } = {}) {
    const o = this.#offsets.get(session.id);
    this.#offsets.delete(session.id);
    if (!o) return;
    const g = this.#market.grant(o.grantId);
    if (!g || g.state !== 'open') return;
    if (reason === 'expired') {
      await this.#market.closeGrant(g.id, { reason: 'expired', observedPlayingMs: o.offsetMs + (session.playedMs || 0) });
      return;
    }
    // A switch to another game keeps the sitting: report the final play and let
    // the next session continue it; the orphan sweep closes it if nothing does.
    await this.#market.reportUsage(g.id, { observedPlayingMs: o.offsetMs + (session.playedMs || 0) });
  }
}
