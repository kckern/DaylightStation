/**
 * Companies (invest): coins into a real price (a stock, a fund) that can go up
 * or down. What the child owns comes first, with its worth now. Below, every
 * company or fund is a picture tile under its group; tapping one opens a single
 * detail view (its picture, its blurb, one stepper, one button), so the screen
 * is never a wall of identical forms.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, Empty, ScreenHead, Stepper } from '../components.jsx';
import { AssetPic, GrowShrinkPic, StackPic } from '../pictures.jsx';
import { IconArrowRight } from '@tabler/icons-react';
import { amountText, coinWord, currencyName, dayText, wholeCoins } from '../bankFormat.js';

function AssetDetail({ asset, bank, person, confirm }) {
  const have = wholeCoins(bank.balances?.[asset.currency] ?? 0);
  const [want, setAmount] = useState(1);
  const amount = Math.max(1, Math.min(want, have));
  const go = () => confirm({
    request: { owner: person, action: 'buy', details: { assetId: asset.id, amount } },
    title: `Put ${amountText(bank, asset.currency, amount)} into ${asset.name}?`,
    picture: <AssetPic asset={asset} />,
    coin: asset.currency,
    coins: amount,
    lines: ['The price goes up and down. You could get back more, or less.'],
    confirmLabel: 'Yes, invest',
    doneTitle: `You own a piece of ${asset.name}!`,
    renderResult: () => <p className="bank-sheet__line">Come back to see what it is worth.</p>,
  });
  return (
    <article className="bank-split" data-testid={`asset-${asset.id}`}>
      <div className="bank-split__controls">
        {/* The picture is on the stage; the head is its name only. */}
        <h3 className="bank-asset-name">{asset.name}</h3>
        {asset.blurb && <p className="bank-asset-blurb">{asset.blurb}</p>}
        {have > 0 && !asset.stale ? (
          <div className="bank-split__amount">
            <h3 className="bank-card__title">How many {coinWord(bank, asset.currency)}?</h3>
            <Stepper label={`Coins into ${asset.name}`} value={amount} min={1} max={have} onChange={setAmount} />
          </div>
        ) : !asset.stale && <p className="bank-why">You need {coinWord(bank, asset.currency)} to invest.</p>}
      </div>
      <div className="bank-split__picture">
        <div className="bank-stage bank-trade">
          <StackPic amount={amount} currency={asset.currency} />
          <IconArrowRight className="bank-trade__arrow" stroke={2.5} aria-hidden="true" />
          <AssetPic asset={asset} />
        </div>
        <p className="bank-split__caption"><GrowShrinkPic currency={asset.currency} /> Your <Amount currency={asset.currency} n={amount} name={currencyName(bank, asset.currency)} /> could grow, or shrink.</p>
        {have > 0 && !asset.stale && <Button variant="primary" className="bank-primary" onClick={go}>Invest {amountText(bank, asset.currency, amount)}</Button>}
      </div>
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
  const [open, setOpen] = useState(null);
  const picked = assets.find((a) => a.id === open) || null;
  const sell = (p) => {
    const cur = assets.find((a) => a.id === p.asset)?.currency || 'gold';
    confirm({
      request: { owner: person, action: 'sell', details: { positionId: p.id } },
      title: `Sell your ${p.name}?`,
      coin: cur, flow: 'gain',
      lines: [`It is worth about ${amountText(bank, cur, wholeCoins(p.value))} now.`],
      confirmLabel: 'Yes, sell',
      doneTitle: 'Sold!',
      renderResult: (r) => <p className="bank-sheet__line">{r?.proceeds != null ? `${amountText(bank, cur, wholeCoins(r.proceeds))} are back in your bank.` : 'Your coins are back in your bank.'}</p>,
    });
  };

  return (
    <div className="bank-screen">
      <ScreenHead title="Companies" onBack={picked ? () => setOpen(null) : onBack} />
      {positions.length > 0 && (
        <>
          <h3 className="bank-ask">What you own</h3>
          <div className="bank-cards">
            {positions.map((p) => {
              const asset = assets.find((a) => a.id === p.asset) || { id: p.asset, name: p.name };
              const cur = asset.currency || 'gold';
              const gain = wholeCoins(p.gain);
              return (
                <article key={p.id} className="bank-card bank-card--pic" data-testid={`position-${p.id}`}>
                  <AssetPic asset={asset} />
                  <div className="bank-card__body">
                    <h3 className="bank-card__title">{p.name}</h3>
                    <p className="bank-card__label">Worth <Amount currency={cur} n={wholeCoins(p.value)} name={currencyName(bank, cur)} /> · you paid {wholeCoins(p.costBasis)}</p>
                    <p className={`bank-gain ${gain > 0 ? 'is-up' : gain < 0 ? 'is-down' : ''}`}>
                      {gain > 0 ? `Up ${gain}` : gain < 0 ? `Down ${-gain}` : 'No change'}
                    </p>
                    {p.stale && <p className="bank-why">Price from {dayText(p.asOf)}.</p>}
                    <Button variant="secondary" onClick={() => sell(p)}>Sell</Button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
      {/* Said once for the screen, not in grey italics on every card. */}
      {assets.some((a) => a.stale) && <p className="bank-why" role="status">Prices are not up to date right now, so buying waits until they are.</p>}
      {picked ? <AssetDetail key={picked.id} asset={picked} bank={bank} person={person} confirm={confirm} />
        : assets.length === 0 ? <Empty>Nothing to invest in right now.</Empty> : groupAssets(assets).map((g) => (
          <section key={g.name || '_'} className="bank-asset-group" data-testid={`asset-group-${g.name || 'none'}`}>
            {g.name && <h4 className="bank-asset-group__title">{g.name}</h4>}
            <div className="bank-asset-tiles">
              {g.assets.map((a) => (
                <Button key={a.id} variant="plain" className="bank-asset-tile" aria-label={a.name} data-testid={`asset-tile-${a.id}`} onClick={() => setOpen(a.id)}>
                  <AssetPic asset={a} />
                  <span className="bank-asset-tile__name">{a.name}</span>
                </Button>
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}
