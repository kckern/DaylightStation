/**
 * Get dollars (cash out): turn earned coins into a printed certificate a
 * parent pays in real money. Controls on the left; on the right the trade
 * drawn: the stack of coins going and the bill they become. The quote says how
 * many dollars and how many coins can go (only earned coins cash out).
 * Certificates not yet paid are listed.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { Amount, Empty, ScreenHead, Stepper } from '../components.jsx';
import { BillPic, StackPic } from '../pictures.jsx';
import { IconArrowRight } from '@tabler/icons-react';
import { amountText, coinWord, currencyName, dayText, usdText, wholeCoins } from '../bankFormat.js';

export default function CashOut({ bank, person, confirm, onBack }) {
  const [want, setCoins] = useState(1);
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState(null);
  const max = quote ? wholeCoins(quote.eligible) : 0;
  // The smallest cash-out the bank allows (min_usd at today's rate), so the
  // stepper never offers an amount that will be refused.
  const minCoins = Math.max(1, quote?.minCoins ?? 1);
  const coins = Math.max(minCoins, Math.min(want, Math.max(minCoins, max)));

  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const r = await marketApi.cashOutQuote(person, coins);
      if (!live) return;
      if (r.ok) { setQuote(r.value); setError(null); } else setError(r.message);
    }, quote ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person, coins]);

  const cur = quote?.currency || 'gold';
  const go = () => confirm({
    request: { owner: person, action: 'cash-out', details: { coins } },
    title: `Get ${usdText(quote.usd)} for ${amountText(bank, cur, coins)}?`,
    picture: <BillPic usd={quote.usd} />,
    coin: cur,
    coins,
    lines: ['A certificate prints. Give it to a grown-up to get the money.'],
    confirmLabel: 'Yes, print it',
    doneTitle: `${usdText(quote.usd)} is yours!`,
    renderResult: (r) => <p className="bank-sheet__line">Your certificate{r?.certificate?.usd != null ? ` for ${usdText(r.certificate.usd)}` : ''} is printing. Take it from the printer.</p>,
  });

  const certs = (bank.instruments || []).filter((i) => i.kind === 'certificate');
  return (
    <div className="bank-screen">
      <ScreenHead title="Get dollars" onBack={onBack} />
      {error && <p className="bank-preview is-refused" role="status">{error}</p>}
      {quote && (max < 1 ? <Empty>You have no earned {currencyName(bank, cur).toLowerCase()} to cash out yet.</Empty>
        : max < minCoins ? <Empty>You need at least {minCoins} earned {currencyName(bank, cur).toLowerCase()} to cash out.</Empty> : (
        <article className="bank-split">
          <div className="bank-split__controls">
            <div className="bank-split__amount">
              <h3 className="bank-card__title">How many {coinWord(bank, cur)}?</h3>
              <Stepper label="Coins to cash out" value={coins} min={minCoins} max={max} onChange={setCoins} />
              <p className="bank-picker__why">{minCoins} is the least that gets dollars. You can use up to {max}.</p>
            </div>
          </div>
          <div className="bank-split__picture" aria-live="polite">
            <div className="bank-stage bank-trade">
              <div className="bank-trade__side"><StackPic amount={coins} currency={cur} /><Amount currency={cur} n={coins} name={currencyName(bank, cur)} /></div>
              <IconArrowRight className="bank-trade__arrow" stroke={2.5} aria-hidden="true" />
              <div className="bank-trade__side"><BillPic usd={quote.usd} /><strong className="bank-trade__usd" role="status">{usdText(quote.usd)}</strong></div>
            </div>
            <Button variant="primary" className="bank-primary" disabled={quote.coins !== coins} onClick={go}>Get {usdText(quote.usd)} for {amountText(bank, cur, coins)}</Button>
          </div>
        </article>
      ))}
      {certs.length > 0 && (
        <>
          <h3 className="bank-ask">Certificates waiting to be paid</h3>
          <ul className="bank-list">
            {certs.map((c) => <li key={c.id}>{c.title || 'Certificate'}: {usdText(c.amount?.usd)}{c.expiresAt ? ` · use by ${dayText(c.expiresAt)}` : ''}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}
