/**
 * The catalogue: one card per package with its price in each currency. Tap a
 * price to buy with that currency; the confirm sheet takes the finger. A card
 * the policy will not sell shows the server's reason, greyed.
 */
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, ScreenHead, Empty } from '../components.jsx';
import { amountText, coinsMissing, currencyName, priceCoins, unitsText } from '../bankFormat.js';

const SELLS = new Set(['allow', 'parent-approval']);

export default function Buy({ bank, person, confirm, onBack }) {
  const items = bank.catalogue || [];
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
      <div className="bank-cards">
        {items.map((item) => {
          const sells = SELLS.has(item.outcome);
          return (
            <article key={item.offer} className={`bank-card${sells ? '' : ' is-off'}`} data-testid={`offer-${item.offer}`}>
              <h3 className="bank-card__title">{unitsText(item.units) || item.label}</h3>
              <p className="bank-card__label">{item.label}</p>
              {item.blurb && <p className="bank-card__blurb">{item.blurb}</p>}
              {!sells && item.message && <p className="bank-card__why">{item.message}</p>}
              {sells && item.outcome === 'parent-approval' && <p className="bank-card__why">{item.message || 'A grown-up says yes first.'}</p>}
              <div className="bank-card__prices">
                {(item.quotes || []).map((q) => {
                  const price = priceCoins(q.amount);
                  const can = sells && item.affordable?.[q.currency] !== false;
                  const short = coinsMissing(q.amount, bank.balances?.[q.currency] ?? 0);
                  return (
                    <div key={q.currency} className="bank-price">
                      <Button variant={can ? 'primary' : 'secondary'} disabled={!can}
                        aria-label={`Buy with ${price} ${currencyName(bank, q.currency)}`}
                        onClick={() => buy(item, q)}>
                        <Amount currency={q.currency} n={price} name={currencyName(bank, q.currency)} size="1.6rem" />
                      </Button>
                      {sells && !can && short > 0 && <span className="bank-price__short">{short} more {currencyName(bank, q.currency).toLowerCase()}</span>}
                    </div>
                  );
                })}
                {(item.unavailable || []).map((u) => (
                  <p key={u.currency} className="bank-card__why">{currencyName(bank, u.currency)}: {u.message}</p>
                ))}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
