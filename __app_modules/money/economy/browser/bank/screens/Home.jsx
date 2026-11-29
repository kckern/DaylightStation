/**
 * One child's bank: balance cards, game time left, the two main actions, the
 * extra tabs the household has switched on (features.*), and the history.
 */
import { Button } from '@/lib/ui/Button.jsx';
import { Amount, Empty } from '../components.jsx';
import { currencyList, currencyName, wholeCoins, minutesText, msToMinutes } from '../bankFormat.js';

export const TABS = [
  { id: 'give', label: 'Give', feature: 'transfers' },
  { id: 'pools', label: 'Pools', feature: 'pools' },
  { id: 'save', label: 'Save', feature: 'savings' },
  { id: 'invest', label: 'Invest', feature: 'investing' },
  { id: 'cashout', label: 'Cash out', feature: 'cashOut' },
];

export default function Home({ bank, onGo, screenLabel }) {
  const metered = Object.entries(bank.products || {}).filter(([, p]) => p?.kind === 'metered');
  const tabs = TABS.filter((t) => bank.features?.[t.feature]);
  const playing = (bank.grants || []).map((g) => {
    const me = (g.participants || []).find((p) => p.person === bank.person);
    return { id: g.id, device: g.device, min: msToMinutes(me?.remainingMs ?? g.remainingMs) };
  });

  return (
    <div className="bank-home">
      <div className="bank-balances">
        {currencyList(bank).map((c) => (
          <div key={c} className={`bank-balance bank-balance--${c}`} data-testid={`balance-${c}`}>
            <Amount currency={c} n={wholeCoins(bank.balances?.[c] ?? 0)} name={currencyName(bank, c)} size="2.6rem" />
            <span className="bank-balance__name">{currencyName(bank, c)}</span>
          </div>
        ))}
      </div>

      {metered.map(([id, p]) => (
        <p key={id} className="bank-time" data-testid={`time-${id}`}>
          {p.label || 'Game time'} left: <strong>{minutesText(p.available)}</strong>
        </p>
      ))}
      {playing.map((g) => (
        <p key={g.id} className="bank-time bank-time--playing">Playing on {screenLabel(g.device)}: {minutesText(g.min)} left</p>
      ))}
      {(bank.approvalsWaiting || []).length > 0 && (
        <p className="bank-note">Waiting for a grown-up to say yes: {bank.approvalsWaiting.length}</p>
      )}

      <div className="bank-main-actions">
        <Button variant="primary" className="bank-big" onClick={() => onGo('buy')}>Buy time</Button>
        <Button variant="primary" className="bank-big" onClick={() => onGo('remote')}>Play on another screen</Button>
      </div>

      {tabs.length > 0 && (
        <div className="bank-tabs">
          {tabs.map((t) => <Button key={t.id} variant="secondary" onClick={() => onGo(t.id)}>{t.label}</Button>)}
        </div>
      )}

      <section className="bank-history" aria-label="History">
        <h3>What happened</h3>
        {(bank.history || []).length === 0
          ? <Empty>Nothing yet.</Empty>
          : <ul>{bank.history.slice(0, 30).map((h) => <li key={h.id}>{h.text}</li>)}</ul>}
      </section>
    </div>
  );
}
