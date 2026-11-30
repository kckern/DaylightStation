/**
 * One child's bank: game time left with Buy time (what most visits are for),
 * a plain list of the other things the household has switched on
 * (features.*), this week, and the last few lines of history in words.
 * Balances live in the header (BankApp), beside the child's name.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { CurrencyIcon, Empty, Face } from '../components.jsx';
import { wholeCoins, minutesText, msToMinutes } from '../bankFormat.js';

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

/**
 * What each verb is for, in one line, from what the child already has there.
 * A plain list (the Nook Stop menu) instead of a row of equal buttons.
 */
export function verbHint(id, bank) {
  const n = (list) => (Array.isArray(list) ? list.length : 0);
  if (id === 'give') return 'Send coins to someone';
  if (id === 'pools') return n(bank.pools) ? `${n(bank.pools)} ${n(bank.pools) === 1 ? 'pool' : 'pools'} going` : 'Save up together for something';
  if (id === 'save') return n(bank.deposits) ? `${n(bank.deposits)} ${n(bank.deposits) === 1 ? 'saving' : 'savings'} growing` : 'Put gold away and get more back';
  if (id === 'invest') return n(bank.positions) ? `You own ${n(bank.positions)}` : 'Own a tiny piece of big companies';
  if (id === 'cashout') return 'Turn gold into real money';
  if (id === 'remote') return 'Use your game time on a TV';
  return '';
}

export default function Home({ bank, onGo, screenLabel, confirm, canRemote = false }) {
  const metered = Object.entries(bank.products || {}).filter(([, p]) => p?.kind === 'metered');
  const verbs = [
    ...(canRemote ? [{ id: 'remote', label: 'Play on another screen' }] : []),
    ...TABS.filter((t) => bank.features?.[t.feature]),
  ];
  const playing = (bank.grants || []).map((g) => {
    const me = (g.participants || []).find((p) => p.person === bank.person);
    return { id: g.id, device: g.device, min: msToMinutes(me?.remainingMs ?? g.remainingMs) };
  });
  const history = (bank.history || []).slice(0, 8);

  return (
    <div className="bank-home">
      <section className="bank-time-hero" aria-label="Game time">
        {metered.map(([id, p]) => (
          <div key={id} className="bank-time-hero__figure" data-testid={`time-${id}`}>
            <span className="bank-time-hero__label">{p.label || 'Game time'} left</span>
            <span className="bank-time-hero__n">{minutesText(p.available)}</span>
          </div>
        ))}
        {playing.map((g) => (
          <p key={g.id} className="bank-time-hero__playing">Playing on {screenLabel(g.device)}: {minutesText(g.min)} left</p>
        ))}
        {(bank.approvalsWaiting || []).length > 0 && (
          <p className="bank-note">Waiting for a grown-up to say yes: {bank.approvalsWaiting.length}</p>
        )}
        <Button variant="primary" className="bank-primary" onClick={() => onGo('buy')}>Buy time</Button>
        <Games bank={bank} confirm={confirm} screenLabel={screenLabel} />
      </section>

      {verbs.length > 0 && (
        <nav className="bank-verbs" aria-label="More">
          {verbs.map((v) => (
            <Button key={v.id} variant="plain" className="bank-verb" aria-label={v.label} onClick={() => onGo(v.id)}>
              <span className="bank-verb__name">{v.label}</span>
              <span className="bank-verb__hint">{verbHint(v.id, bank)}</span>
            </Button>
          ))}
        </nav>
      )}

      <div className="bank-ledger">
        <WeekStatement person={bank.person} statement={bank.statement} />
        <section className="bank-history" aria-label="What happened">
          <h3>What happened</h3>
          {history.length === 0
            ? <Empty>Nothing yet.</Empty>
            : (
              <ul>
                {history.map((h) => (
                  <li key={h.id}>
                    <span className="bank-history__amount">
                      {Object.entries(h.amounts || {}).map(([c, d]) => (
                        <span key={c} className={`bank-history__leg bank-amount--${c}${d < 0 ? ' is-out' : ''}`}>
                          <CurrencyIcon currency={c} size="1.1em" label={c} />
                          <span className="bank-amount__n">{d < 0 ? '\u2212' : '+'}{signedWhole(d)}</span>
                        </span>
                      ))}
                    </span>
                    <span className="bank-history__what">{h.what || h.text}</span>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </div>
  );
}

/** A ledger leg as whole coins; a real amount under one coin reads "<1", never 0. */
function signedWhole(d) {
  const w = wholeCoins(Math.abs(d));
  return w === 0 && Math.abs(d) > 0 ? '<1' : w;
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
      {lines.length === 0 ? <Empty>Nothing moved this week yet.</Empty> : lines.map((l) => <p key={l} className="bank-week__line">{l}</p>)}
      {lines.length > 0 && <Button variant="plain" className="bank-link" onClick={print}>Print my week</Button>}
      {note && <p className="bank-week__note" role="status">{note}</p>}
    </section>
  );
}
