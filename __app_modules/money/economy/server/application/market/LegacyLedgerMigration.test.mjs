// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { LegacyLedgerMigration } from './LegacyLedgerMigration.mjs';
import { JournalEconomyDatastore } from '../../adapters/persistence/JournalEconomyDatastore.mjs';
import { walletId } from '../../domain/market/journal.mjs';

const legacyEntries = {
  k1: [
    { id: 'a', at: '2026-11-01T10:00:00Z', kind: 'earn', currency: 'silver', delta: 56, ref: 'earn:k1:x', action: 'payout:x', source: 'payout' },
    { id: 'b', at: '2026-11-02T23:00:00Z', kind: 'convert', currency: 'silver', delta: -56, ref: 'close:k1:w:silver' },
    { id: 'c', at: '2026-11-02T23:00:00Z', kind: 'convert', currency: 'gold', delta: 5.6, ref: 'close:k1:w:gold' },
    { id: 'd', at: '2026-11-03T10:00:00Z', kind: 'pass', currency: 'silver', delta: 0, ref: 'pass:k1:2026-11-03' },
    { id: 'e', at: '2026-11-03T10:00:01Z', kind: 'spend', currency: 'gold', delta: -2, ref: 'pass:k1:2026-11-03:spend' },
  ],
};
const legacy = {
  readAllTransactions: (u) => legacyEntries[u] || [],
  readWallet: () => ({}), writeWallet: () => ({}),
};

describe('legacy migration and the journal-backed datastore', () => {
  it('plans with no differences, applies idempotently, and reads back in legacy shape', async () => {
    const m = makeMarket({ mode: 'off' });
    const mig = new LegacyLedgerMigration({ legacyDatastore: legacy, ledger: m.ledger, listUsers: () => ['k1', 'k2'] });
    const plan = mig.plan();
    expect(plan.users).toHaveLength(1);
    expect(plan.users[0]).toMatchObject({ entries: 5, transactions: 4, markers: 1, differences: [] });
    await mig.apply();
    await mig.apply();
    expect(m.ledger.balance(walletId('k1', 'gold'))).toBe(3.6);
    expect(m.ledger.balance(walletId('k1', 'silver'))).toBe(0);
    const ds = new JournalEconomyDatastore({ legacy, ledger: m.ledger, hasUser: (u) => u === 'k1' });
    const back = ds.readAllTransactions('k1');
    expect(back.map((e) => e.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(back[0]).toEqual(legacyEntries.k1[0]);
    expect(await ds.appendTransaction('ghost', { id: 'z', kind: 'earn', delta: 1 })).toBeNull();
  });
  it('legacy appends land in the journal even while the market is off, and market spending reads back as spend', async () => {
    const m = makeMarket({ mode: 'off' });
    const ds = new JournalEconomyDatastore({ legacy, ledger: m.ledger });
    await ds.appendTransaction('k1', { id: 'p1', at: '2026-11-25T10:00:00Z', kind: 'earn', currency: 'silver', delta: 30, ref: 'r1' });
    expect(m.ledger.balance(walletId('k1', 'silver'))).toBe(30);
    m.setConfig({ mode: 'live' });
    const q = await m.market.quote('k1', 'block', 'silver');
    await m.market.purchase({ person: 'k1', quote: q, intentId: 'i', authorizedBy: { kind: 'fingerprint', person: 'k1' } });
    const entries = ds.readAllTransactions('k1');
    expect(entries.at(-1)).toMatchObject({ kind: 'spend', currency: 'silver', delta: -10, source: 'market' });
  });
});
