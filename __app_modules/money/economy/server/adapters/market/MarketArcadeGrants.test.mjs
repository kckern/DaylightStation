// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { IntentService } from '../../application/market/IntentService.mjs';
import { MarketArcadeGrants } from './MarketArcadeGrants.mjs';
import { EnforceArcadeGameBudget } from '../../../../../games/arcade/server/application/usecases/EnforceArcadeGameBudget.mjs';

const people = { isKnown: () => true, parents: () => ['mom'] };

async function setup(extra = {}) {
  const m = makeMarket({ arcade: { product: 'game-time', unpaid: 'stop' }, ...extra });
  const intents = new IntentService({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, people });
  const bridge = new MarketArcadeGrants({ market: m.market, intents, getConfig: () => m.ledger.config(), isAdmin: async (u) => u === 'mom' });
  await m.fund('k1', 'silver', 30);
  const quote = await m.market.quote('k1', 'block', 'silver');
  await m.market.purchase({ person: 'k1', quote, intentId: 'p1', authorizedBy: { kind: 'fingerprint', person: 'k1' } });
  return { ...m, intents, bridge };
}
const session = (o = {}) => ({ id: 's1', deviceId: 'livingroom-tv', playedMs: 0, userId: null, isEnded: () => false, end() {}, ...o });

describe('market arcade grants', () => {
  it('unpaid play on an enforced device gets nothing; admins are unlimited', async () => {
    const t = await setup();
    expect(await t.bridge.forSession(session())).toMatchObject({ grantedMs: 0, grantRef: 'unpaid' });
    expect(await t.bridge.forSession(session({ userId: 'mom' }))).toEqual({ grantedMs: null, grantRef: 'admin' });
  });
  it('a remote-start at the reader opens the grant on that device; play burns time; a game switch continues it', async () => {
    const t = await setup();
    const i = await t.intents.create({ owner: 'k1', action: 'remote-start', details: { product: 'game-time', device: 'livingroom-tv' } });
    await t.intents.scan(i.id, { person: 'k1' });
    let g = await t.bridge.forSession(session({ playedMs: 0 }));
    expect(g).toMatchObject({ grantedMs: 600000, ladderMs: [180000, 60000] });
    g = await t.bridge.forSession(session({ playedMs: 4 * 60000 }));
    expect(g.grantedMs).toBe(600000);
    await t.bridge.sessionEnded(session({ playedMs: 4 * 60000 }));
    g = await t.bridge.forSession(session({ id: 's2', playedMs: 60000 }));
    expect(g.grantedMs).toBe(60000 + 5 * 60000);
    expect(t.market.available('k1', 'game-time')).toBe(5);
  });
  it('drives the real arcade enforcer: warns at the configured rungs once each, then stops', async () => {
    const t = await setup();
    const i = await t.intents.create({ owner: 'k1', action: 'remote-start', details: { device: 'livingroom-tv' } });
    await t.intents.scan(i.id, { person: 'k1' });
    const said = []; const stopped = [];
    const enforcer = new EnforceArcadeGameBudget({
      grants: t.bridge,
      terminator: { endPlay: async (d) => { stopped.push(d); return { ok: true }; } },
      speaker: { say: async (_d, text) => said.push(text) },
      sessions: { save: async () => {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    for (const min of [0, 6, 7.5, 9.2, 9.5, 10]) await enforcer.progress(session({ playedMs: min * 60000 }));
    expect(said).toEqual(['3 minutes of arcade time left. Please save your game.', '1 minute of arcade time left. Please save your game.', 'Arcade time is over.']);
    expect(stopped).toEqual(['livingroom-tv']);
    expect(t.market.available('k1', 'game-time')).toBe(0);
    expect(t.market.openGrants()).toHaveLength(0);
  });
  it('a self-metered grant (the browser emulator) is not enforced by the arcade', async () => {
    const t = await setup();
    await t.market.openGrant({ product: 'game-time', device: 'garage-tv', consumer: 'arcade', participants: ['k1'], meter: 'self' });
    expect(await t.bridge.forSession(session({ deviceId: 'garage-tv' }))).toMatchObject({ grantedMs: null });
  });
  it('mayStart: refuses a launch with no time on the device; a remote-start, family time or an admin allows it; nothing opens', async () => {
    const t = await setup();
    expect(await t.bridge.mayStart({ deviceId: 'livingroom-tv' })).toEqual({ allowed: false, reason: 'no_play_time' });
    expect(await t.bridge.mayStart({ deviceId: 'livingroom-tv', userId: 'mom' })).toEqual({ allowed: true, via: 'admin' });
    const i = await t.intents.create({ owner: 'k1', action: 'remote-start', details: { product: 'game-time', device: 'livingroom-tv' } });
    await t.intents.scan(i.id, { person: 'k1' });
    expect(await t.bridge.mayStart({ deviceId: 'livingroom-tv' })).toEqual({ allowed: true, via: 'remote-start' });
    expect(t.market.openGrants({ product: 'game-time' })).toHaveLength(0);
    expect(await t.bridge.mayStart({ deviceId: 'office-tv' })).toMatchObject({ allowed: false });
    await t.market.openGrant({ product: 'game-time', device: 'office-tv', consumer: 'arcade', participants: ['mom'], unlimited: true });
    expect(await t.bridge.mayStart({ deviceId: 'office-tv' })).toEqual({ allowed: true, via: 'grant' });
  });
  it('mayStart has no opinion when unpaid play is allowed or the market is not live', async () => {
    const t = await setup({ arcade: { product: 'game-time', unpaid: 'allow' } });
    expect(await t.bridge.mayStart({ deviceId: 'livingroom-tv' })).toBeNull();
    const off = new MarketArcadeGrants({ market: t.market, intents: t.intents, getConfig: () => ({ valid: true, config: { ...t.ledger.config().config, mode: 'off' } }) });
    expect(await off.mayStart({ deviceId: 'livingroom-tv' })).toBeNull();
  });
});
