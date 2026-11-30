/**
 * The catalogue as a list (Animal Crossing's shop): one row per package, what
 * it gets you on the left, its price in each currency on the right. Tap a
 * price to buy with that currency; the confirm sheet takes the finger. A row
 * the policy will not sell stays, with the server's reason in readable text.
 */
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, ScreenHead, Empty } from '../components.jsx';
import { amountText, coinWord, coinsMissing, currencyName, priceCoins, unitsText } from '../bankFormat.js';

const SELLS = new Set(['allow', 'parent-approval']);

export default function Buy({ bank, person, confirm, onBack }) {
  const items = bank.catalogue || [];
  const refusals = items.filter((i) => !SELLS.has(i.outcome)).map((i) => i.message);
  const shared = items.length > 1 && refusals.length === items.length && refusals.every((m) => m && m === refusals[0]) ? refusals[0] : null;
  const buy = (item, q) => {
    const price = priceCoins(q.amount);
    const what = unitsText(item.units) || item.label;
    confirm({
      request: { owner: person, action: 'purchase', offer: item.offer, currency: q.currency },
      title: `Buy ${what}?`,
      lines: [
        `${item.label}: ${what} for ${amountText(bank, q.currency, price)}.`,
        ...(item.outcome === 'parent-approval' ? ['A grown-up will need to say yes first.'] : []),
      ],
      confirmLabel: 'Yes, buy it',
      renderResult: (r) => <p className="bank-sheet__line">{r?.approval ? 'Now a grown-up needs to say yes.' : `You bought ${what}.`}</p>,
    });
  };

  return (
    <div className="bank-screen">
      <ScreenHead title="Buy time" onBack={onBack} />
      {items.length === 0 && <Empty>There is nothing to buy right now.</Empty>}
      {/* One reason that holds back every package (spending paused) is said once. */}
      {shared && <p className="bank-why bank-why--banner" role="status">{shared}</p>}
      <ul className="bank-offers">
        {items.map((item) => {
          const sells = SELLS.has(item.outcome);
          const units = unitsText(item.units);
          // "Quick play / 15 minutes", once: a blurb that only repeats the size is dropped.
          const blurb = item.blurb && item.blurb !== units ? item.blurb : null;
          const quotes = item.quotes || [];
          return (
            <li key={item.offer} className={`bank-offer${sells ? '' : ' is-off'}`} data-testid={`offer-${item.offer}`}>
              <div className="bank-offer__what">
                <h3 className="bank-offer__name">{item.label || units}</h3>
                <p className="bank-offer__size">{[units !== item.label ? units : null, blurb].filter(Boolean).join('. ')}</p>
                {!sells && item.message && item.message !== shared && <p className="bank-why">{item.message}</p>}
                {sells && item.outcome === 'parent-approval' && <p className="bank-why">{item.message || 'A grown-up says yes first.'}</p>}
                {(item.unavailable || []).map((u) => (
                  <p key={u.currency} className="bank-why">{currencyName(bank, u.currency)}: {u.message}</p>
                ))}
              </div>
              <div className="bank-offer__prices">
                {quotes.map((q, i) => {
                  const price = priceCoins(q.amount);
                  const can = sells && item.affordable?.[q.currency] !== false;
                  const short = coinsMissing(q.amount, bank.balances?.[q.currency] ?? 0);
                  return (
                    <div key={q.currency} className="bank-price">
                      {i > 0 && <span className="bank-price__or">or</span>}
                      <div className="bank-price__pay">
                        <Button variant="secondary" className={`bank-price__btn bank-price__btn--${q.currency}`} disabled={!can}
                          aria-label={`Buy with ${price} ${currencyName(bank, q.currency)}`}
                          onClick={() => buy(item, q)}>
                          <Amount currency={q.currency} n={price} name={currencyName(bank, q.currency)} size="1.5rem" />
                        </Button>
                        {sells && !can && short > 0 && <span className="bank-price__short">{short} more {coinWord(bank, q.currency, short)}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
