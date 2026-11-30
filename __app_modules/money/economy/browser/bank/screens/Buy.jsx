/**
 * The shop: one card per package with a picture of what it gets you (a clock
 * filled to the minutes, more clocks for more time, a treat), the number first
 * ("15 minutes"), and its price as coins to hand over. Tap a price to buy with
 * that currency; the whole card buys too when exactly one price can be paid,
 * and nudges the prices when the child has a choice. The confirm sheet takes
 * the finger. A card the policy will not sell stays, with the reason in
 * readable text; a household pause is said once by the bank.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { Amount, ScreenHead, Empty, useTicker } from '../components.jsx';
import { OfferPic } from '../pictures.jsx';
import { tileSpans } from './Home.jsx';
import { amountText, coinWord, coinsMissing, currencyName, priceCoins, unitsText } from '../bankFormat.js';

const SELLS = new Set(['allow', 'parent-approval']);

/**
 * The game time the child has now. It counts on the spot from the total before
 * the purchase to that total plus the package, as the clock's wedge sweeps in,
 * so the headline and the number never disagree; once the refreshed bank
 * arrives its own figure wins.
 */
export function TimeNow({ bank, product, before, gain, delayMs = 1500 }) {
  const first = useRef(bank);
  const [landed, setLanded] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLanded(true), delayMs); return () => clearTimeout(t); }, [delayMs]);
  const live = Math.floor(Number(bank.products?.[product]?.available) || 0);
  const refreshed = bank !== first.current;
  const target = !landed ? before : refreshed ? live : before + gain;
  const shown = useTicker(target, 1400);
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
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-shop' }), []);
  const items = bank.catalogue || [];
  const [nudged, setNudged] = useState(null);
  useEffect(() => { if (!nudged) return undefined; const t = setTimeout(() => setNudged(null), 900); return () => clearTimeout(t); }, [nudged]);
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
      ...(Number.isFinite(item.units?.minutes) && item.product && bank.products?.[item.product] ? {
        renderAfter: (b, r) => (r?.approval ? null : (
          <TimeNow bank={b} product={item.product} gain={Math.round(item.units.minutes)}
            before={Math.floor(Number(bank.products[item.product].available) || 0)} />
        )),
      } : {}),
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

  // A tap anywhere on a card: buy when one price can be paid, else point at the prices.
  const payable = (item) => (SELLS.has(item.outcome) ? (item.quotes || []).filter((q) => item.affordable?.[q.currency] !== false) : []);
  const tapCard = (item) => {
    const can = payable(item);
    logger.info('bank.shop.card-tap', { offer: item.offer, payable: can.length });
    if (can.length === 1) buy(item, can[0]);
    else if (can.length > 1) setNudged(item.offer);
  };

  return (
    <div className="bank-screen">
      <ScreenHead title="Shop" onBack={onBack} />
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
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
            <li key={item.offer} className={`bank-shop__item${sells ? '' : ' is-off'}${payable(item).length ? ' is-payable' : ''}${nudged === item.offer ? ' is-nudged' : ''}`}
              data-testid={`offer-${item.offer}`} data-faces={Number.isFinite(item.units?.minutes) ? Math.min(3, Math.max(1, Math.ceil(item.units.minutes / 60))) : undefined}
              style={{ gridColumn: `span ${spans[idx]}` }} onClick={() => tapCard(item)}>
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
                          onClick={(e) => { e.stopPropagation(); buy(item, q); }}>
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
