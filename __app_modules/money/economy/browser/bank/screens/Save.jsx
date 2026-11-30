/**
 * Save: put coins away for a set time and get interest back. The preview is
 * the server's promise ("you get N more on <day>"). Open deposits can be
 * taken out early when the household allows it.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { Amount, Choices, Empty, ScreenHead, Stepper } from '../components.jsx';
import { amountText, currencyName, dayText, wholeCoins } from '../bankFormat.js';

const UNIT = { d: ['day', 'days'], w: ['week', 'weeks'], m: ['month', 'months'], y: ['year', 'years'] };
export function termText(term) {
  const m = /^(\d+)\s*([dwmy])$/i.exec(String(term || ''));
  if (!m) return term ? String(term) : '';
  const n = Number(m[1]); const [one, many] = UNIT[m[2].toLowerCase()];
  return `${n} ${n === 1 ? one : many}`;
}

/** The plan's own label, with its term only when the label doesn't already say it. */
export const planText = (o) => {
  const term = termText(o.term);
  return !term || String(o.label || '').includes(term) ? (o.label || term) : `${o.label} · ${term}`;
};

/**
 * What the saver gets back, in the bank's words ("5 gold coins"); "plus 0
 * more" promises nothing, so it is left out.
 */
export function backText(day, amountWords, extraWords) {
  return extraWords ? `On ${day} you get ${amountWords} back plus ${extraWords} more.` : `On ${day} you get your ${amountWords} back.`;
}

const canBreak = (ew) => !!ew && ew !== 'none' && ew.mode !== 'none' && ew.mode !== 'forbidden' && ew.allowed !== false;

export default function Save({ bank, person, confirm, onBack }) {
  const offers = bank.depositOffers || [];
  const [offerId, setOfferId] = useState(offers[0]?.id || null);
  const offer = offers.find((o) => o.id === offerId) || null;
  const have = wholeCoins(bank.balances?.[offer?.currency] ?? 0);
  const min = Math.max(1, offer?.min ?? 1);
  const max = Math.min(have, offer?.max ?? Infinity);
  const [want, setAmount] = useState(min);
  const amount = Math.max(min, Math.min(want, max));
  const [preview, setPreview] = useState(null);
  const enough = max >= min;

  useEffect(() => {
    if (!offer || !enough) { setPreview(null); return undefined; }
    let live = true;
    const t = setTimeout(async () => {
      const r = await marketApi.previewDeposit(person, offer.id, amount);
      if (live) setPreview(r.ok ? r.value : { error: r.message });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [person, offer, amount, enough]);

  const save = () => confirm({
    request: { owner: person, action: 'deposit', details: { offerId: offer.id, amount } },
    title: `Save ${amountText(bank, offer.currency, amount)}?`,
    lines: [
      `They stay put for ${termText(offer.term)}.`,
      ...(preview?.interestAtMaturity != null && wholeCoins(preview.interestAtMaturity) > 0 ? [`On ${dayText(preview.maturesAt)} you get them back plus ${amountText(bank, offer.currency, wholeCoins(preview.interestAtMaturity))}.`] : []),
    ],
    confirmLabel: 'Yes, save them',
    renderResult: () => <p className="bank-sheet__line">Saved. Watch them grow.</p>,
  });
  const takeOut = (d) => confirm({
    request: { owner: person, action: 'deposit-break', details: { depositId: d.id } },
    title: 'Take your savings out early?',
    lines: [d.earlyWithdrawal?.forfeit === 'interest' ? 'You get your coins back, but not the extra.' : 'You get your coins back now.'],
    confirmLabel: 'Yes, take them out',
    renderResult: (r) => <p className="bank-sheet__line">{r?.returned != null ? `${amountText(bank, d.currency, wholeCoins(r.returned))} are back in your bank.` : 'Your coins are back in your bank.'}</p>,
  });

  return (
    <div className="bank-screen">
      <ScreenHead title="Save" onBack={onBack} />
      {(bank.deposits || []).length > 0 && (
        <div className="bank-cards">
          {bank.deposits.map((d) => (
            <article key={d.id} className="bank-card" data-testid={`deposit-${d.id}`}>
              <h3 className="bank-card__title"><Amount currency={d.currency} n={wholeCoins(d.balance)} name={currencyName(bank, d.currency)} /></h3>
              <p className="bank-card__label">Saved {wholeCoins(d.principal)} · ready {dayText(d.maturesAt)}</p>
              {canBreak(d.earlyWithdrawal) && <Button variant="secondary" onClick={() => takeOut(d)}>Take out early</Button>}
            </article>
          ))}
        </div>
      )}
      {offers.length === 0 ? <Empty>There is no way to save right now.</Empty> : (
        <article className="bank-card">
          <h3 className="bank-card__title">Save more</h3>
          <Choices label="Savings plan" value={offerId} onChange={setOfferId}
            options={offers.map((o) => ({ value: o.id, label: planText(o) }))} />
          {enough ? (
            <>
              <Stepper label="Coins to save" value={amount} min={min} max={max} onChange={setAmount} />
              {preview?.interestAtMaturity != null && (
                <p className="bank-preview" role="status">{backText(dayText(preview.maturesAt), amountText(bank, offer.currency, amount), wholeCoins(preview.interestAtMaturity) > 0 ? amountText(bank, offer.currency, wholeCoins(preview.interestAtMaturity)) : null)}</p>
              )}
              {preview?.error && <p className="bank-preview is-refused" role="status">{preview.error}</p>}
              <Button variant="primary" className="bank-primary" onClick={save}>Save {amountText(bank, offer.currency, amount)}</Button>
            </>
          ) : <p className="bank-why">You need {min} {currencyName(bank, offer?.currency).toLowerCase()} to start this plan.</p>}
        </article>
      )}
    </div>
  );
}
