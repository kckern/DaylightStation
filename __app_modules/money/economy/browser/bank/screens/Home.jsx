/**
 * One child's bank: balance cards, game time left, the two main actions, the
 * extra tabs the household has switched on (features.*), and the history.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { Amount, Empty, Face } from '../components.jsx';
import { currencyList, currencyName, wholeCoins, minutesText, msToMinutes } from '../bankFormat.js';

export const TABS = [
  { id: 'give', label: 'Give', feature: 'transfers' },
  { id: 'pools', label: 'Pools', feature: 'pools' },
  { id: 'save', label: 'Save', feature: 'savings' },
  { id: 'invest', label: 'Invest', feature: 'investing' },
  { id: 'cashout', label: 'Cash out', feature: 'cashOut' },
];

/**
 * Games running in the house (spec §7.3): join one you are not in, or pay for
 * a player in your game who asked to be covered.
 */
export function gameActions(bank) {
  const me = bank.person;
  const out = [];
  for (const g of bank.openGames || []) {
    const parts = g.participants || [];
    const inIt = parts.some((p) => p.person === me);
    if (!inIt) { out.push({ kind: 'join', game: g }); continue; }
    for (const guest of g.coverAsked || []) {
      if (guest === me) continue;
      const who = parts.find((p) => p.person === guest);
      out.push({ kind: 'cover', game: g, guest, guestName: who?.name || guest });
    }
  }
  return out;
}

function Games({ bank, confirm, screenLabel }) {
  const actions = gameActions(bank);
  if (!actions.length || !confirm) return null;
  const join = (g) => confirm({
    request: { owner: bank.person, action: 'join', details: { grantId: g.id, person: bank.person } },
    title: `Join ${g.hostName || g.host}'s game?`,
    lines: [`On ${screenLabel(g.device)}. Your own game time counts while you play.`],
    confirmLabel: 'Yes, join',
    renderResult: () => <p className="bank-sheet__line">You are in! Go to {screenLabel(g.device)}.</p>,
  });
  const cover = (g, guest, guestName) => confirm({
    request: { owner: bank.person, action: 'cover', details: { grantId: g.id, guest } },
    title: `Pay for ${guestName}'s time?`,
    lines: [`${guestName} is out of game time. Your time pays for both of you on ${screenLabel(g.device)}.`],
    confirmLabel: 'Yes, pay for it',
    renderResult: () => <p className="bank-sheet__line">You are paying for {guestName}'s time now.</p>,
  });
  return (
    <section className="bank-games" aria-label="Games in the house">
      {actions.map((a) => (a.kind === 'join' ? (
        <Button key={`join-${a.game.id}`} variant="secondary" className="bank-game" aria-label={`Join ${a.game.hostName || a.game.host}'s game on ${screenLabel(a.game.device)}`} onClick={() => join(a.game)}>
          <Face id={a.game.host} name={a.game.hostName} size="sm" />
          {`Join ${a.game.hostName || a.game.host}'s game on ${screenLabel(a.game.device)}`}
        </Button>
      ) : (
        <Button key={`cover-${a.game.id}-${a.guest}`} variant="primary" className="bank-game" aria-label={`Pay for ${a.guestName}'s time`} onClick={() => cover(a.game, a.guest, a.guestName)}>
          <Face id={a.guest} name={a.guestName} size="sm" />
          {`Pay for ${a.guestName}'s time`}
        </Button>
      )))}
    </section>
  );
}

export default function Home({ bank, onGo, screenLabel, confirm }) {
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

      <Games bank={bank} confirm={confirm} screenLabel={screenLabel} />

      <div className="bank-main-actions">
        <Button variant="primary" className="bank-big" onClick={() => onGo('buy')}>Buy time</Button>
        <Button variant="primary" className="bank-big" onClick={() => onGo('remote')}>Play on another screen</Button>
      </div>

      {tabs.length > 0 && (
        <div className="bank-tabs">
          {tabs.map((t) => <Button key={t.id} variant="secondary" onClick={() => onGo(t.id)}>{t.label}</Button>)}
        </div>
      )}

      <WeekStatement person={bank.person} statement={bank.statement} />

      <section className="bank-history" aria-label="History">
        <h3>What happened</h3>
        {(bank.history || []).length === 0
          ? <Empty>Nothing yet.</Empty>
          : <ul>{bank.history.slice(0, 30).map((h) => <li key={h.id}>{h.text}</li>)}</ul>}
      </section>
    </div>
  );
}

/** This week in plain words, with a "print my week" slip. */
function WeekStatement({ person, statement }) {
  const [note, setNote] = useState(null);
  const lines = statement?.lines || [];
  if (!statement) return null;
  const print = async () => {
    setNote('Printing…');
    const r = await marketApi.printStatement(person);
    setNote(r.ok ? 'Your week is printing.' : r.message);
  };
  return (
    <section className="bank-week" aria-label="This week">
      <h3>This week</h3>
      {lines.length === 0 ? <Empty>Nothing moved this week yet.</Empty> : <ul>{lines.map((l) => <li key={l}>{l}</li>)}</ul>}
      {lines.length > 0 && <Button variant="secondary" onClick={print}>Print my week</Button>}
      {note && <p className="bank-week__note" role="status">{note}</p>}
    </section>
  );
}
