/**
 * The mapping between the earning side's per-user ledger entries and the
 * household journal (spec §16). Pure.
 */
import { walletId, houseId, movementLines, parseAccountId } from './journal.mjs';

const MAP = {
  earn: ['payout', 'mint', 'earned'],
  prize: ['prize', 'mint', 'earned'],
  deposit: ['deposit', 'deposits', 'gift'],
  spend: ['purchase', 'sales', null],
  withdraw: ['cash-out-redeem', 'cash-out', null],
  adjust: ['adjust', 'adjust', 'earned'],
  convert: ['conversion', 'mint', 'earned'],
};

/**
 * Who a legacy entry was authorized by. A payout an Admin correction batch
 * made (`meta.correction`, PayoutService.settle) names the grown-up, the
 * batch and the school week it paid for, so the batch can find its own
 * transactions and the week's paid figure counts them in that week.
 */
function authorizedByOf(txn) {
  const c = txn.meta?.correction;
  if (c?.batch) return { kind: 'admin', person: c.actor ?? null, batch: c.batch, week: c.week ?? null, job: 'economy', source: txn.source || null };
  return { kind: 'system', job: 'economy', source: txn.source || null };
}

export function legacyToJournalSpec(userId, txn, { trancheBalances = {}, spendOrder } = {}) {
  const currency = txn.currency || 'silver';
  const [type, house, tranche] = MAP[txn.kind] || ['adjust', 'adjust', 'earned'];
  const wallet = walletId(userId, currency);
  const h = houseId(house, currency);
  let lines;
  if (txn.delta > 0) {
    lines = [{ account: h, delta: -txn.delta }, { account: wallet, delta: txn.delta, tranche: tranche || 'earned' }];
  } else {
    const amount = -txn.delta;
    try {
      lines = movementLines({ from: wallet, to: h, amount, trancheBalances, order: spendOrder, precision: 6 });
    } catch {
      // Overdraft (an adjust may push below zero): draw every positive tranche
      // first, and only the remainder below zero on 'earned'.
      lines = [];
      let left = amount;
      for (const [tr, v] of Object.entries(trancheBalances || {})) {
        if (!(v > 0) || left <= 0) continue;
        const take = Math.min(v, left);
        lines.push({ account: wallet, delta: -take, tranche: tr });
        left = Math.round((left - take) * 1e6) / 1e6;
      }
      if (left > 0) lines.push({ account: wallet, delta: -left, tranche: 'earned' });
      lines.push({ account: h, delta: amount });
    }
  }
  return {
    id: txn.id, at: txn.at, type,
    ref: `legacy:${userId}:${txn.id}`,
    authorizedBy: authorizedByOf(txn),
    lines,
    meta: { legacy: { ...txn, currency } },
  };
}

/** Legacy-shaped entries for a user's wallets from journal transactions. */
export function journalToLegacyEntries(userId, txns) {
  const out = [];
  const prefix = `acct:${userId}:wallet:`;
  for (const t of txns) {
    if (t.meta?.legacy) {
      if (t.meta.legacy && t.lines.some((l) => l.account.startsWith(prefix))) out.push(t.meta.legacy);
      continue;
    }
    const net = {};
    for (const l of t.lines) {
      if (!l.account.startsWith(prefix)) continue;
      const cur = parseAccountId(l.account).currency;
      net[cur] = Math.round(((net[cur] || 0) + l.delta) * 1e6) / 1e6;
    }
    for (const [currency, delta] of Object.entries(net)) {
      if (delta === 0) continue;
      out.push({
        id: `${t.id}:${currency}`, at: t.at, kind: delta > 0 ? (t.type === 'prize' ? 'prize' : 'earn') : 'spend',
        currency, delta, action: `market:${t.type}`, source: 'market', ref: `market:${t.ref}:${currency}`,
        ...(t.note ? { note: t.note } : {}),
        meta: { market: { type: t.type, links: t.links || null } },
      });
    }
  }
  return out;
}
