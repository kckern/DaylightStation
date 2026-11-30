/**
 * Save together (pools): coins saved together toward one goal, each pool a jar
 * filling toward its target. A child can add coins to a
 * pool they are in, join one they are not, say yes to spending a pool that has
 * reached its target, or start a new one from a few set goals.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, Choices, CurrencyIcon, Face, ScreenHead, Stepper } from '../components.jsx';
import { JarPic } from '../pictures.jsx';
import { amountText, currencyList, currencyName, dayText, wholeCoins } from '../bankFormat.js';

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
    picture: <JarPic amount={bal + amount} currency={pool.currency} />,
    coin: pool.currency,
    lines: [`It goes toward: ${pool.goal || pool.name}.`],
    confirmLabel: 'Yes, add it',
    doneTitle: `Added to ${pool.name}!`,
    renderResult: () => <p className="bank-sheet__line">Added to {pool.name}.</p>,
  });
  const join = () => confirm({
    request: { owner: person, action: 'pool-join', details: { poolId: pool.id } },
    doneTitle: `You are in ${pool.name}!`, sound: null,
    title: `Join ${pool.name}?`, lines: [`You can add coins toward ${pool.goal || pool.name}.`], confirmLabel: 'Yes, join',
    renderResult: () => <p className="bank-sheet__line">You are in {pool.name}.</p>,
  });
  const approve = () => confirm({
    request: { owner: person, action: 'pool-approve', details: { poolId: pool.id } },
    doneTitle: 'Your yes is counted!',
    title: `Spend ${pool.name}?`, lines: [`You are saying yes to spending the pool on ${pool.goal || pool.name}.`], confirmLabel: 'Yes, spend it',
    renderResult: (r) => <p className="bank-sheet__line">{r?.state === 'spent' ? 'The pool is spent.' : 'Your yes is counted.'}</p>,
  });

  return (
    <article className="bank-card bank-card--pic" data-testid={`pool-${pool.id}`}>
      <JarPic amount={bal} currency={pool.currency} />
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
    title: `Start a pool for ${goal}?`, lines: [`Goal: ${amountText(bank, currency, target)}.`], confirmLabel: 'Yes, start it',
    picture: <JarPic amount={target} currency={currency} />, coin: currency, sound: null, doneTitle: 'Your pool is ready!',
    renderResult: () => <p className="bank-sheet__line">Your pool is ready. Others can join it now.</p>,
  });
  return (
    <article className="bank-split">
      <div className="bank-split__controls">
        <h3 className="bank-card__title">Start a new pool</h3>
        <Choices label="Goal" value={goal} onChange={setGoal} options={POOL_GOALS.map((g) => ({ value: g, label: g }))} />
        <Choices label="Pool currency" value={currency} onChange={setCurrency}
          options={currencies.map((c) => ({ value: c, aria: currencyName(bank, c), label: <><CurrencyIcon currency={c} /> {currencyName(bank, c)}</> }))} />
        <Stepper label="Pool goal" value={target} min={5} max={1000} step={5} bigStep={50} all={false} onChange={setTarget} />
        <Button variant="primary" className="bank-primary" disabled={!!bank.paused} onClick={go}>Start a pool for {goal}</Button>
      </div>
      <div className="bank-split__picture">
        <JarPic amount={target} currency={currency} />
        <p className="bank-split__caption">{goal}: everyone fills one jar to <Amount currency={currency} n={target} name={currencyName(bank, currency)} /></p>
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
