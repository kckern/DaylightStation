/**
 * Save together (pools): coins saved together toward one goal, each pool a jar
 * filling toward its target. A child can add coins to a
 * pool they are in, join one they are not, say yes to spending a pool that has
 * reached its target, or start a new one from a few set goals.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, Choices, CoinTile, Face, ScreenHead, Stepper } from '../components.jsx';
import { GoalPic, JarPic } from '../pictures.jsx';
import { amountText, coinWord, currencyList, currencyName, dayText, wholeCoins } from '../bankFormat.js';

export const POOL_GOALS = ['Movie night', 'A new game', 'A treat to share', 'A family trip'];

function PoolCard({ pool, bank, person, nameOf, confirm }) {
  const mine = (pool.members || []).includes(person);
  const have = wholeCoins(bank.balances?.[pool.currency] ?? 0);
  const [want, setAmount] = useState(1);
  const amount = Math.max(1, Math.min(want, have));
  const bal = wholeCoins(pool.balance);
  const pct = pool.target > 0 ? Math.min(100, Math.round((pool.balance / pool.target) * 100)) : 0;
  const reached = pool.target > 0 && pool.balance >= pool.target;

  const add = () => confirm({
    request: { owner: person, action: 'contribute', details: { poolId: pool.id, amount } },
    title: `Add ${amountText(bank, pool.currency, amount)} to ${pool.name}?`,
    picture: <JarPic amount={bal + amount} currency={pool.currency} fillTo={pool.target > 0 ? Math.min(1, (bal + amount) / pool.target) : null} />,
    coin: pool.currency,
    coins: amount,
    lines: [`It goes toward: ${pool.goal || pool.name}.`],
    confirmLabel: 'Yes, add it',
    doneTitle: `Added to ${pool.name}!`,
    renderResult: () => <p className="bank-sheet__line">Added to {pool.name}.</p>,
  });
  const join = () => confirm({
    request: { owner: person, action: 'pool-join', details: { poolId: pool.id } },
    doneTitle: `You are in ${pool.name}!`, sound: null,
    title: `Join the ${pool.name} jar?`, lines: [`You can add coins toward ${pool.goal || pool.name}.`], confirmLabel: 'Yes, join',
    renderResult: () => <p className="bank-sheet__line">You are saving for {pool.name} now.</p>,
  });
  const approve = () => confirm({
    request: { owner: person, action: 'pool-approve', details: { poolId: pool.id } },
    doneTitle: 'Your yes is counted!',
    title: `Spend the ${pool.name} jar?`, lines: [`You are saying yes to spending the jar on ${pool.goal || pool.name}.`], confirmLabel: 'Yes, spend it',
    renderResult: (r) => <p className="bank-sheet__line">{r?.state === 'spent' ? 'The jar is spent.' : 'Your yes is counted.'}</p>,
  });

  return (
    <article className="bank-card bank-card--pic" data-testid={`pool-${pool.id}`}>
      <JarPic amount={bal} currency={pool.currency} fillTo={1} />
      <div className="bank-card__body">
      <h3 className="bank-card__title">{pool.name}</h3>
      {pool.goal && pool.goal !== pool.name && <p className="bank-card__label">{pool.goal}</p>}
      <div className="bank-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
      <p className="bank-card__label">
        <Amount currency={pool.currency} n={bal} name={currencyName(bank, pool.currency)} /> of {wholeCoins(pool.target)}
        {pool.deadline && <> · by {dayText(pool.deadline)}</>}
      </p>
      <div className="bank-members">{(pool.members || []).map((m) => <Face key={m} id={m} name={nameOf(m)} size="sm" />)}</div>
      {mine ? (
        <>
          {have > 0 && (
            <div className="bank-row">
              <Stepper label={`Add to ${pool.name}`} value={amount} min={1} max={have} onChange={setAmount} />
              <Button variant="primary" onClick={add}>Add {amountText(bank, pool.currency, amount)}</Button>
            </div>
          )}
          {reached && <Button variant="primary" onClick={approve}>Say yes to spending it</Button>}
        </>
      ) : <Button variant="primary" onClick={join}>Join</Button>}
      </div>
    </article>
  );
}

function NewPool({ bank, person, confirm }) {
  const currencies = currencyList(bank).filter((c) => c !== 'gems');
  const [goal, setGoal] = useState(POOL_GOALS[0]);
  const [currency, setCurrency] = useState(currencies[0] || 'silver');
  const [target, setTarget] = useState(50);
  const go = () => confirm({
    request: { owner: person, action: 'pool-create', details: { name: goal, goal, target, currency } },
    title: `Start a shared jar for ${goal}?`, lines: [`Goal: ${amountText(bank, currency, target)}.`], confirmLabel: 'Yes, start it',
    picture: <GoalPic goal={goal} />, coin: currency, sound: null, doneTitle: 'Your shared jar is ready!',
    renderResult: () => <p className="bank-sheet__line">Others can join it and add coins now.</p>,
  });
  return (
    <article className="bank-split">
      <div className="bank-split__controls">
        <h3 className="bank-card__title">What are you saving for?</h3>
        <Choices label="Goal" value={goal} onChange={setGoal}
          options={POOL_GOALS.map((g) => ({ value: g, aria: g, label: <span className="bank-goal"><span className="bank-goal__pic"><GoalPic goal={g} /></span>{g}</span> }))} />
        <h3 className="bank-card__title">Which coins?</h3>
        <Choices label="Pool currency" value={currency} onChange={setCurrency}
          options={currencies.map((c) => {
            // The same coin plaques as Give: the coin, how many you have, its name.
            const n = wholeCoins(bank.balances?.[c] ?? 0);
            return { value: c, aria: currencyName(bank, c), label: <CoinTile currency={c} n={n} word={coinWord(bank, c, n)} size="lg" /> };
          })} />
        <h3 className="bank-card__title">How many coins is the goal?</h3>
        <Stepper label="Pool goal" value={target} min={5} max={1000} step={5} bigStep={50} all={false} onChange={setTarget} />
      </div>
      <div className="bank-split__picture">
        <div className="bank-stage bank-goal-stage"><span className="bank-goal-stage__goal"><GoalPic goal={goal} /></span><JarPic amount={0} currency={currency} fillTo={1} /></div>
        <p className="bank-split__caption">Everyone fills one jar to <Amount currency={currency} n={target} name={currencyName(bank, currency)} /></p>
        <Button variant="primary" className="bank-primary" onClick={go}>Start saving for {goal}</Button>
      </div>
    </article>
  );
}

export default function Pools({ bank, person, nameOf, confirm, onBack }) {
  const pools = bank.pools || [];
  return (
    <div className="bank-screen">
      <ScreenHead title="Save together" onBack={onBack} />
      {pools.length > 0 && (
        <div className="bank-cards">
          {pools.map((p) => <PoolCard key={p.id} pool={p} bank={bank} person={person} nameOf={nameOf} confirm={confirm} />)}
        </div>
      )}
      <NewPool bank={bank} person={person} confirm={confirm} />
    </div>
  );
}
