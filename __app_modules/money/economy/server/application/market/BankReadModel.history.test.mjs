import { describe, it, expect } from 'vitest';
import { historySentence, whatFor } from './BankReadModel.mjs';

// A child reads these lines on the garage bank. Shapes are the live journal's:
// migrated payouts carry their old action in `meta.legacy.action`.
const CUR = { silver: { display: { name: 'Silver' } }, gold: { display: { name: 'Gold' } }, gems: { display: { name: 'Gems' } } };
const line = (currency, delta) => ({ account: `acct:kid1:wallet:${currency}`, delta });
const legacy = (action, type, lines) => ({ id: 't', at: '2026-11-29T10:00:00Z', type, lines, meta: { legacy: { action } } });

describe('BankReadModel history wording', () => {
  it('names a payout by its earn rule label, never the raw id', () => {
    const t = legacy('payout:piano-polish-diamond', 'payout', [line('gems', 1)]);
    const s = historySentence(t, 'kid1', CUR, {}, {}, { 'piano-polish-diamond': 'Piece polished near full speed' });
    expect(s.text).toBe('+1 gems · Piece polished near full speed');
    expect(s.what).toBe('Piece polished near full speed');
    expect(s.text).not.toMatch(/payout:/);
  });

  it('words a rule the ruleset no longer names instead of printing its id', () => {
    expect(whatFor(legacy('payout:worksheet-done', 'payout', []), 'kid1', {}, {}, {})).toBe('Worksheet done');
  });

  it('reads a legacy week close as silver turning into gold', () => {
    expect(whatFor(legacy('week-close', 'conversion', []), 'kid1', {}, {}, {})).toBe('Silver turned into gold');
  });

  it('keeps the type words for entries with no legacy action', () => {
    const t = { id: 't', at: 'x', type: 'interest', lines: [line('gold', 2)] };
    expect(historySentence(t, 'kid1', CUR).what).toBe('Interest');
  });
});

describe('BankReadModel spending paused', () => {
  it('reads the household switch, false when absent', async () => {
    const { spendingPaused } = await import('./BankReadModel.mjs');
    expect(spendingPaused({ spending_paused: true })).toBe(true);
    expect(spendingPaused({})).toBe(false);
    expect(spendingPaused(null)).toBe(false);
  });
});
