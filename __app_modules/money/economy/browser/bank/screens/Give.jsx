/**
 * Give silver or gold coins to someone in the household: who, then which
 * coins and how many, on the left; on the right the gift drawn (the giver's
 * face, the coins, the receiver's face). Two fingers: the giver confirms,
 * then the receiver. The preview line is the server's word on whether the
 * gift is allowed before anyone touches the reader.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { Amount, Choices, CoinTile, Empty, Face, ScreenHead, Stepper } from '../components.jsx';
import { StackPic } from '../pictures.jsx';
import { IconArrowRight } from '@tabler/icons-react';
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
  const gift = (
    <div className="bank-gift">
      <Face id={person} name={nameOf(person)} size="lg" />
      <IconArrowRight className="bank-trade__arrow" stroke={2.5} aria-hidden="true" />
      <StackPic amount={amount} currency={currency} />
      <IconArrowRight className="bank-trade__arrow" stroke={2.5} aria-hidden="true" />
      <Face id={to} name={nameOf(to)} size="lg" />
    </div>
  );
  const go = () => confirm({
    request: { owner: person, action: 'transfer', details: { to, currency, amount } },
    title: `Give ${what} to ${nameOf(to)}?`,
    picture: gift,
    coin: currency,
    coins: amount,
    lines: [`${nameOf(person)} puts a finger on the scanner first, then ${nameOf(to)}.`],
    confirmLabel: 'Yes, give it',
    doneTitle: `${nameOf(to)} got your gift!`,
    renderResult: () => <p className="bank-sheet__line">{nameOf(to)} got {what}.</p>,
  });

  return (
    <div className="bank-screen bank-give">
      <ScreenHead title="Give" onBack={onBack} />
      <div className="bank-split">
        <div className="bank-split__controls">
          <section className="bank-step">
            <h3 className="bank-step__title">Who gets it?</h3>
            <Choices label="Give to" value={to} onChange={setTo}
              options={targets.map((id) => ({ value: id, aria: nameOf(id), label: <span className="bank-person"><Face id={id} name={nameOf(id)} size="lg" /><span>{nameOf(id)}</span></span> }))} />
          </section>
          <section className="bank-step">
            <h3 className="bank-step__title">Which coins, and how many?</h3>
            <div className="bank-step__row">
              <Choices label="Currency" value={currency} onChange={setCurrency}
                options={currencies.map((c) => {
                  const n = wholeCoins(bank.balances[c]);
                  return { value: c, aria: coinWord(bank, c), label: <CoinTile currency={c} n={n} word={coinWord(bank, c, n)} size="lg" /> };
                })} />
              <Stepper label="Amount" value={amount} min={1} max={max} onChange={setAmount} />
            </div>
          </section>
        </div>
        <div className="bank-split__picture" aria-live="polite">
          <div className="bank-stage">{gift}</div>
          <p className="bank-split__caption">{nameOf(to)} gets <Amount currency={currency} n={amount} name={coinWord(bank, currency, amount)} /></p>
          {preview?.message && <p className={`bank-preview${refused ? ' is-refused' : ''}`} role="status">{preview.message}</p>}
          <Button variant="primary" className="bank-primary" disabled={refused || amount < 1 || !to} onClick={go}>Give {what} to {nameOf(to)}</Button>
        </div>
      </div>
    </div>
  );
}
