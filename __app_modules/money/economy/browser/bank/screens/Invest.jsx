/**
 * Invest: coins into a real price (a stock, a fund) that can go up or down.
 * Shows what the child holds, its worth now, and lets them buy more or sell.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, Empty, ScreenHead, Stepper } from '../components.jsx';
import { amountText, currencyName, dayText, wholeCoins } from '../bankFormat.js';

function AssetBuy({ asset, bank, person, confirm }) {
  const have = wholeCoins(bank.balances?.[asset.currency] ?? 0);
  const [want, setAmount] = useState(1);
  const amount = Math.max(1, Math.min(want, have));
  const go = () => confirm({
    request: { owner: person, action: 'buy', details: { assetId: asset.id, amount } },
    title: `Put ${amountText(bank, asset.currency, amount)} into ${asset.name}?`,
    lines: ['The price goes up and down. You could get back more, or less.'],
    confirmLabel: 'Yes, invest',
    renderResult: () => <p className="bank-sheet__line">You own some {asset.name} now.</p>,
  });
  return (
    <article className="bank-card" data-testid={`asset-${asset.id}`}>
      <h3 className="bank-card__title">{asset.name}</h3>
      {asset.blurb && <p className="bank-card__label">{asset.blurb}</p>}
      {have > 0 && !asset.stale ? (
        <div className="bank-row">
          <Stepper label={`Coins into ${asset.name}`} value={amount} min={1} max={have} onChange={setAmount} />
          <Button variant="primary" onClick={go}>Invest {amountText(bank, asset.currency, amount)}</Button>
        </div>
      ) : !asset.stale && <p className="bank-why">You need {currencyName(bank, asset.currency).toLowerCase()} to invest.</p>}
    </article>
  );
}

/** Assets in config order, gathered under their `group` (ungrouped first). */
export function groupAssets(assets) {
  const groups = [];
  for (const a of assets) {
    const name = a.group || null;
    let g = groups.find((x) => x.name === name);
    if (!g) { g = { name, assets: [] }; if (name === null) groups.unshift(g); else groups.push(g); }
    g.assets.push(a);
  }
  return groups;
}

export default function Invest({ bank, person, confirm, onBack }) {
  const positions = bank.positions || [];
  const assets = bank.assets || [];
  const sell = (p) => {
    const cur = assets.find((a) => a.id === p.asset)?.currency || 'gold';
    confirm({
      request: { owner: person, action: 'sell', details: { positionId: p.id } },
      title: `Sell your ${p.name}?`,
      lines: [`It is worth about ${amountText(bank, cur, wholeCoins(p.value))} now.`],
      confirmLabel: 'Yes, sell',
      renderResult: (r) => <p className="bank-sheet__line">{r?.proceeds != null ? `${amountText(bank, cur, wholeCoins(r.proceeds))} are back in your bank.` : 'Sold.'}</p>,
    });
  };

  return (
    <div className="bank-screen">
      <ScreenHead title="Invest" onBack={onBack} />
      <h3 className="bank-ask">What you own</h3>
      {positions.length === 0 ? <Empty>You do not own any yet.</Empty> : (
        <div className="bank-cards">
          {positions.map((p) => {
            const cur = assets.find((a) => a.id === p.asset)?.currency || 'gold';
            const gain = wholeCoins(p.gain);
            return (
              <article key={p.id} className="bank-card" data-testid={`position-${p.id}`}>
                <h3 className="bank-card__title">{p.name}</h3>
                <p className="bank-card__label">Worth <Amount currency={cur} n={wholeCoins(p.value)} name={currencyName(bank, cur)} /> · you paid {wholeCoins(p.costBasis)}</p>
                <p className={`bank-gain ${gain > 0 ? 'is-up' : gain < 0 ? 'is-down' : ''}`}>
                  {gain > 0 ? `Up ${gain}` : gain < 0 ? `Down ${-gain}` : 'No change'}
                </p>
                {p.stale && <p className="bank-why">Price from {dayText(p.asOf)}.</p>}
                <Button variant="secondary" onClick={() => sell(p)}>Sell</Button>
              </article>
            );
          })}
        </div>
      )}
      <h3 className="bank-ask">Buy</h3>
      {/* Said once for the screen, not in grey italics on every card. */}
      {assets.some((a) => a.stale) && <p className="bank-why" role="status">Prices are not up to date right now, so buying waits until they are.</p>}
      {assets.length === 0 ? <Empty>Nothing to invest in right now.</Empty> : groupAssets(assets).map((g) => (
        <section key={g.name || '_'} className="bank-asset-group" data-testid={`asset-group-${g.name || 'none'}`}>
          {g.name && <h4 className="bank-asset-group__title">{g.name}</h4>}
          <div className="bank-cards">
            {g.assets.map((a) => <AssetBuy key={a.id} asset={a} bank={bank} person={person} confirm={confirm} />)}
          </div>
        </section>
      ))}
    </div>
  );
}
