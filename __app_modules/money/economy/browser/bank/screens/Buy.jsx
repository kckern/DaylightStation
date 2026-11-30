/**
 * The shop: one card per package with a picture of what it gets you (a clock
 * filled to the minutes, a treat), the number first ("15 minutes"), and its
 * price as coins to hand over. Tap a price to buy with that currency; the
 * confirm sheet takes the finger. A card the policy will not sell stays, with
 * the reason in readable text; a household pause is said once by the bank.
 */
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, ScreenHead, Empty, useTicker } from '../components.jsx';
import { OfferPic } from '../pictures.jsx';
import { tileSpans } from './Home.jsx';
import { amountText, coinWord, coinsMissing, currencyName, priceCoins, unitsText } from '../bankFormat.js';

const SELLS = new Set(['allow', 'parent-approval']);

/** The game time the child has now, counting up as the bank refreshes under the success sheet. */
function TimeNow({ bank, product }) {
  const p = bank.products?.[product];
  const shown = useTicker(Math.floor(Number(p?.available) || 0), 1400);
  if (!p) return null;
  return (
    <p className="bank-sheet__after" data-testid="time-now">
      <span className="bank-sheet__after-n">{shown}</span> {shown === 1 ? 'minute' : 'minutes'} of game time now
    </p>
  );
}

/** A package's title, number first: "15 minutes", else its own name. */
export const offerTitle = (item) => (Number.isFinite(item.units?.minutes) ? unitsText(item.units) : item.label || unitsText(item.units));

/** What the child got, as the sheet's title once it is done. */
export function gotTitle(item) {
  if (Number.isFinite(item.units?.minutes)) return `${unitsText(item.units)} more game time!`;
  return `You got ${/^(a|an|the)\s/i.test(item.label || '') ? item.label : `a ${String(item.label || 'treat').toLowerCase()}`}!`;
}

export default function Buy({ bank, person, confirm, onBack }) {
  const items = bank.catalogue || [];
  const refusals = items.filter((i) => !SELLS.has(i.outcome)).map((i) => i.message);
  const shared = items.length > 1 && refusals.length === items.length && refusals.every((m) => m && m === refusals[0]) ? refusals[0] : null;
  const spans = tileSpans(items.length);

  const buy = (item, q) => {
    const price = priceCoins(q.amount);
    const what = offerTitle(item);
    // Not enough of this coin: say the gap, and offer the other coin when it would pay.
    const other = (item.quotes || []).find((o) => o.currency !== q.currency && item.affordable?.[o.currency] !== false);
    confirm({
      request: { owner: person, action: 'purchase', offer: item.offer, currency: q.currency },
      title: `Buy ${what}?`,
      picture: <OfferPic item={item} />,
      coin: q.currency,
      coins: price,
      ...(Number.isFinite(item.units?.minutes) && item.product ? { renderAfter: (b) => <TimeNow bank={b} product={item.product} /> } : {}),
      lines: [
        `It costs ${amountText(bank, q.currency, price)}.`,
        ...(item.outcome === 'parent-approval' ? ['A grown-up will need to say yes first.'] : []),
      ],
      confirmLabel: `Pay ${amountText(bank, q.currency, price)}`,
      doneTitle: gotTitle(item),
      renderResult: (r) => <p className="bank-sheet__line">{r?.approval ? 'Now a grown-up needs to say yes.' : `${amountText(bank, q.currency, price)} paid.`}</p>,
      nextStep: () => {
        const short = coinsMissing(q.amount, bank.balances?.[q.currency] ?? 0);
        return {
          text: short > 0 ? `You need ${short} more ${coinWord(bank, q.currency, short)}.` : null,
          ...(other ? { label: `Pay ${amountText(bank, other.currency, priceCoins(other.amount))} instead`, run: () => buy(item, other) } : {}),
        };
      },
    });
  };

  return (
    <div className="bank-screen">
      <ScreenHead title="Buy" onBack={onBack} />
      {items.length === 0 && <Empty>There is nothing to buy right now.</Empty>}
      {/* One reason that holds back every package is said once (the bank's own banner says a pause). */}
      {shared && !bank.paused && <p className="bank-why bank-why--banner" role="status">{shared}</p>}
      <ul className="bank-shop">
        {items.map((item, idx) => {
          const sells = SELLS.has(item.outcome);
          const title = offerTitle(item);
          const sub = [item.label !== title ? item.label : null, item.blurb && item.blurb !== title && !/^\d+ minutes$/.test(item.blurb) ? item.blurb : null].filter(Boolean).join(': ');
          const quotes = item.quotes || [];
          return (
            <li key={item.offer} className={`bank-shop__item${sells ? '' : ' is-off'}`} data-testid={`offer-${item.offer}`} style={{ gridColumn: `span ${spans[idx]}` }}>
              <div className="bank-shop__pic"><OfferPic item={item} /></div>
              <div className="bank-shop__what">
                <h3 className="bank-shop__name">{title}</h3>
                {sub && <p className="bank-shop__sub">{sub}</p>}
                {!sells && item.message && item.message !== shared && <p className="bank-why">{item.message}</p>}
                {sells && item.outcome === 'parent-approval' && <p className="bank-why">{item.message || 'A grown-up says yes first.'}</p>}
                {(item.unavailable || []).map((u) => (
                  <p key={u.currency} className="bank-why">{currencyName(bank, u.currency)}: {u.message}</p>
                ))}
              </div>
              <div className="bank-shop__prices">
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
                        {item.affordable?.[q.currency] === false && short > 0 && <span className="bank-price__short">{short} more {coinWord(bank, q.currency, short)}</span>}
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
