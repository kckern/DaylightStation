/**
 * Printed instruments: cash-out certificates and vouchers (spec §9.4). Pure.
 *
 * instrument = { id, kind: certificate|voucher, owner, product?, amount?: { currency, coins, usd },
 *   state: pending-print|issued|redeemed|voided|expired, issuedAt, expiresAt, supersedes?, supersededBy? }
 */

export const INSTRUMENT_STATES = Object.freeze(['pending-print', 'issued', 'redeemed', 'voided', 'expired']);

/** The text a QR encodes: an opaque, scannable token for redemption. */
export const instrumentToken = (inst) => `dsx:${inst.kind}:${inst.id}`;
export function parseInstrumentToken(s) {
  const m = /^dsx:(certificate|voucher):([\w-]+)$/.exec(String(s || '').trim());
  return m ? { kind: m[1], id: m[2] } : null;
}

/** Can this instrument be redeemed now? → { ok, code } */
export function redeemable(inst, nowMs) {
  if (!inst) return { ok: false, code: 'UNKNOWN_INSTRUMENT' };
  if (inst.state === 'redeemed' || inst.state === 'redeeming') return { ok: false, code: 'ALREADY_REDEEMED' };
  if (inst.state === 'voided') return { ok: false, code: 'VOIDED' };
  if (inst.state === 'pending-print') return { ok: false, code: 'NOT_ISSUED' };
  if (inst.state === 'expired' || (inst.expiresAt && Date.parse(inst.expiresAt) <= nowMs)) return { ok: false, code: 'EXPIRED' };
  return { ok: true };
}

/** Lines for the thermal print (text; the printer adapter renders the QR). */
export function certificateLines(inst, { personName, coinName }) {
  const lines = [];
  if (inst.kind === 'certificate') {
    lines.push({ style: 'title', text: 'CASH CERTIFICATE' });
    lines.push({ style: 'big', text: `$${Number(inst.amount.usd).toFixed(2)}` });
    lines.push({ text: `${inst.amount.coins} ${coinName}` });
  } else {
    lines.push({ style: 'title', text: 'VOUCHER' });
    lines.push({ style: 'big', text: inst.title || inst.product });
  }
  lines.push({ text: `For: ${personName}` });
  lines.push({ text: `Issued: ${inst.issuedAt.slice(0, 10)}` });
  if (inst.expiresAt) lines.push({ text: `Good until: ${inst.expiresAt.slice(0, 10)}` });
  lines.push({ style: 'qr', text: instrumentToken(inst) });
  lines.push({ style: 'small', text: `No. ${inst.id}` });
  lines.push({ style: 'small', text: 'A grown-up scans this to redeem it.' });
  return lines;
}
