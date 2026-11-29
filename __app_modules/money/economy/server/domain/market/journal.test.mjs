import { describe, it, expect } from 'vitest';
import {
  buildTransaction, foldJournal, allocateDebit, movementLines, reversalOf, integrityProblems,
  walletId, houseId, escrowId, parseAccountId, JournalError, eligibleBalance,
} from './journal.mjs';

const C = { silver: { precision: 0 }, gold: { precision: 6 }, gems: { precision: 0 } };
const sys = { kind: 'system', job: 'test' };
const tx = (o) => buildTransaction({ id: o.id || 't', at: '2026-11-28T00:00:00Z', authorizedBy: sys, ...o }, C);

describe('journal', () => {
  it('parses every account id shape', () => {
    expect(parseAccountId(walletId('learner-a', 'gold'))).toMatchObject({ kind: 'wallet', owner: 'learner-a', currency: 'gold' });
    expect(parseAccountId(houseId('mint', 'silver'))).toMatchObject({ kind: 'house', name: 'mint', currency: 'silver' });
    expect(parseAccountId(escrowId('ent:1', 'silver'))).toMatchObject({ kind: 'escrow', name: 'ent:1' });
    expect(() => parseAccountId('nope')).toThrow(JournalError);
  });

  it('accepts a balanced transaction and snaps gold to 6 places', () => {
    const t = tx({ type: 'payout', ref: 'r1', lines: [
      { account: houseId('mint', 'gold'), delta: -(56 * 0.1) },
      { account: walletId('learner-a', 'gold'), delta: 56 * 0.1, tranche: 'earned' },
    ] });
    expect(t.lines[1].delta).toBe(5.6);
  });

  it('refuses unbalanced, zero, unknown-currency and tranche-on-house lines', () => {
    const base = { type: 'payout', ref: 'r' };
    expect(() => tx({ ...base, lines: [{ account: houseId('mint', 'silver'), delta: -5 }, { account: walletId('a', 'silver'), delta: 4 }] }))
      .toThrow(/sum to -1/);
    expect(() => tx({ ...base, lines: [{ account: houseId('mint', 'silver'), delta: -0.2 }, { account: walletId('a', 'silver'), delta: 0.2 }] }))
      .toThrow(/rounds to zero/);
    expect(() => tx({ ...base, lines: [{ account: houseId('mint', 'zz'), delta: -1 }, { account: walletId('a', 'zz'), delta: 1 }] }))
      .toThrow(/unknown currency/);
    expect(() => tx({ ...base, lines: [{ account: houseId('mint', 'silver'), delta: -1, tranche: 'earned' }, { account: walletId('a', 'silver'), delta: 1 }] }))
      .toThrow(/does not carry tranches/);
    expect(() => tx({ ...base, type: 'bogus', lines: [] })).toThrow(/unknown transaction type/);
  });

  it('balances each currency separately (a conversion)', () => {
    const t = tx({ type: 'conversion', ref: 'c', lines: [
      { account: walletId('a', 'silver'), delta: -56, tranche: 'earned' },
      { account: houseId('mint', 'silver'), delta: 56 },
      { account: houseId('mint', 'gold'), delta: -5.6 },
      { account: walletId('a', 'gold'), delta: 5.6, tranche: 'earned' },
    ] });
    expect(t.lines).toHaveLength(4);
  });

  it('folds exactly, per tranche', () => {
    const txns = [
      tx({ id: 1, type: 'payout', ref: 'a', lines: [{ account: houseId('mint', 'gold'), delta: -5.6 }, { account: walletId('a', 'gold'), delta: 5.6, tranche: 'earned' }] }),
      tx({ id: 2, type: 'payout', ref: 'b', lines: [{ account: houseId('mint', 'gold'), delta: -4.7 }, { account: walletId('a', 'gold'), delta: 4.7, tranche: 'gift' }] }),
    ];
    const b = foldJournal(txns, C);
    expect(b[walletId('a', 'gold')]).toEqual({ total: 10.3, tranches: { earned: 5.6, gift: 4.7 } });
    expect(b[houseId('mint', 'gold')].total).toBe(-10.3);
  });

  it('allocates a debit by spend order and eligibility', () => {
    const tr = { earned: 10, purchased: 3, gift: 2 };
    expect(allocateDebit(tr, 4, { order: ['purchased', 'gift', 'earned'] }))
      .toEqual([{ tranche: 'purchased', amount: 3 }, { tranche: 'gift', amount: 1 }]);
    expect(() => allocateDebit(tr, 11, { order: ['earned'], eligible: ['earned'] })).toThrow(/not enough/);
    try { allocateDebit(tr, 11, { order: ['earned'], eligible: ['earned'] }); } catch (e) { expect(e.details.shortfall).toBe(1); }
    expect(eligibleBalance(tr, { eligible: ['earned', 'gift'] })).toBe(12);
  });

  it('movement lines keep provenance unless landAs overrides', () => {
    const lines = movementLines({ from: walletId('a', 'silver'), to: walletId('b', 'silver'), amount: 5,
      trancheBalances: { purchased: 2, earned: 10 }, order: ['purchased', 'earned'], landAs: 'gift' });
    expect(lines).toEqual([
      { account: walletId('a', 'silver'), delta: -2, tranche: 'purchased' },
      { account: walletId('b', 'silver'), delta: 2, tranche: 'gift' },
      { account: walletId('a', 'silver'), delta: -3, tranche: 'earned' },
      { account: walletId('b', 'silver'), delta: 3, tranche: 'gift' },
    ]);
    const toEscrow = movementLines({ from: walletId('a', 'silver'), to: escrowId('e1', 'silver'), amount: 1, trancheBalances: { earned: 1 } });
    expect(toEscrow[1]).toEqual({ account: escrowId('e1', 'silver'), delta: 1 });
  });

  it('a reversal negates and the integrity check finds problems', () => {
    const t = tx({ id: 'x', type: 'payout', ref: 'p', lines: [{ account: houseId('mint', 'silver'), delta: -5 }, { account: walletId('a', 'silver'), delta: 5 }] });
    const r = reversalOf(t, { id: 'y', at: 'now', authorizedBy: sys }, C);
    expect(r.ref).toBe('reverse:p');
    expect(foldJournal([t, r], C)[walletId('a', 'silver')].total).toBe(0);
    const bad = { id: 'z', ref: 'p', lines: [{ account: walletId('a', 'silver'), delta: -9 }] };
    const probs = integrityProblems([t, bad], C).map((p) => p.code).sort();
    expect(probs).toEqual(['DUPLICATE_REF', 'NEGATIVE', 'UNBALANCED']);
  });
});
