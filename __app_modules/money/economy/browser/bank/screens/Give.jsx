/**
 * Give silver or gold coins to someone in the household, in two numbered
 * steps (who; which coins and how many). Two fingers: the giver confirms,
 * then the receiver. The preview line is the server's word on whether the
 * gift is allowed before anyone touches the reader.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { Choices, CoinTile, Empty, Face, ScreenHead, Stepper } from '../components.jsx';
import { amountText, coinWord, currencyList, wholeCoins } from '../bankFormat.js';

export default function Give({ bank, person, targets, nameOf, confirm, onBack }) {
  // Only what the household lets a child give (features.transferCurrencies),
  // and only what they have: never offer gems the server will refuse.
  const allowed = bank.features?.transferCurrencies;
  const currencies = currencyList(bank)
    .filter((c) => !Array.isArray(allowed) || allowed.includes(c))
    .filter((c) => wholeCoins(bank.balances?.[c] ?? 0) > 0);
  const [to, setTo] = useState(targets[0] || null);
  const [currency, setCurrency] = useState(currencies[0] || null);
  const [amount, setAmount] = useState(1);
  const [preview, setPreview] = useState(null);
  const max = wholeCoins(bank.balances?.[currency] ?? 0);

  useEffect(() => { if (amount > max) setAmount(Math.max(1, max)); }, [max, amount]);
  useEffect(() => {
    if (!to || !currency || amount < 1) { setPreview(null); return undefined; }
    let live = true;
    const t = setTimeout(async () => {
      const r = await marketApi.previewTransfer({ from: person, to, currency, amount });
      if (live) setPreview(r.ok ? r.value : { outcome: 'refuse', message: r.message });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [person, to, currency, amount]);

  if (!targets.length) return <div className="bank-screen"><ScreenHead title="Give" onBack={onBack} /><Empty>There is no one to give to here.</Empty></div>;
  if (!currencies.length) return <div className="bank-screen"><ScreenHead title="Give" onBack={onBack} /><Empty>You have nothing you can give yet.</Empty></div>;

  const refused = preview?.outcome === 'refuse' || preview?.outcome === 'quote-only';
  const what = amountText(bank, currency, amount);
  const go = () => confirm({
    request: { owner: person, action: 'transfer', details: { to, currency, amount } },
    title: `Give ${what} to ${nameOf(to)}?`,
    lines: [`${nameOf(person)} touches the reader first, then ${nameOf(to)}.`],
    confirmLabel: 'Yes, give it',
    renderResult: () => <p className="bank-sheet__line">{nameOf(to)} got {what}.</p>,
  });

  return (
    <div className="bank-screen bank-give">
      <ScreenHead title="Give" onBack={onBack} />
      <section className="bank-step">
        <h3 className="bank-step__title"><span className="bank-step__n">1</span> Who gets it?</h3>
        <Choices label="Give to" value={to} onChange={setTo}
          options={targets.map((id) => ({ value: id, aria: nameOf(id), label: <span className="bank-person"><Face id={id} name={nameOf(id)} size="lg" /><span>{nameOf(id)}</span></span> }))} />
      </section>
      <section className="bank-step">
        <h3 className="bank-step__title"><span className="bank-step__n">2</span> Which coins, and how many?</h3>
        <div className="bank-step__row">
          <Choices label="Currency" value={currency} onChange={setCurrency}
            options={currencies.map((c) => {
              const n = wholeCoins(bank.balances[c]);
              return { value: c, aria: coinWord(bank, c), label: <CoinTile currency={c} n={n} word={coinWord(bank, c, n)} size="lg" /> };
            })} />
          <Stepper label="Amount" value={amount} min={1} max={max} onChange={setAmount} />
        </div>
      </section>
      {preview?.message && <p className={`bank-preview${refused ? ' is-refused' : ''}`} role="status">{preview.message}</p>}
      <div className="bank-main-actions">
        <Button variant="primary" className="bank-primary" disabled={refused || amount < 1 || !to} onClick={go}>Give {what} to {nameOf(to)}</Button>
      </div>
    </div>
  );
}
