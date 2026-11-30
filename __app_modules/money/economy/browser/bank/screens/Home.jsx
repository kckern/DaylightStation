/**
 * One child's bank, laid out for a TV across the garage: game time with its
 * price and Buy time (what most visits are for), the other things the
 * household has switched on as picture tiles (features.*), this week as coin
 * chips, and the history grouped by day with times. Balances live in the
 * header (BankApp), beside the child's name.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { IconGift, IconPigMoney, IconUsersGroup, IconChartLine, IconCash, IconDeviceTv, IconPrinter } from '@tabler/icons-react';
import { CoinTile, CurrencyIcon, Empty, Face } from '../components.jsx';
import { amountText, coinWord, currencyList, minutesText, msToMinutes, priceCoins, wholeCoins } from '../bankFormat.js';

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

/** What each verb is for, in one line, from what the child already has there. */
export function verbHint(id, bank) {
  const n = (list) => (Array.isArray(list) ? list.length : 0);
  if (id === 'give') {
    const allowed = bank.features?.transferCurrencies;
    const words = (Array.isArray(allowed) && allowed.length ? allowed : ['silver', 'gold']).map((c) => coinWord(bank, c));
    return `Send ${words.join(' or ')} to someone`;
  }
  if (id === 'pools') return n(bank.pools) ? `${n(bank.pools)} ${n(bank.pools) === 1 ? 'pool' : 'pools'} going` : 'Save up with others for one thing';
  if (id === 'save') return n(bank.deposits) ? `${n(bank.deposits)} ${n(bank.deposits) === 1 ? 'saving' : 'savings'} growing` : 'Lock gold coins away, get extra back';
  if (id === 'invest') return n(bank.positions) ? `You own ${n(bank.positions)}` : 'Own a tiny piece of real companies';
  if (id === 'cashout') return 'Trade gold coins for real dollars';
  if (id === 'remote') return 'Use your game time on a TV';
  return '';
}

/**
 * Column spans on a 6-column grid so a row of tiles never leaves a hole: up to
 * 3 tiles share one row; 4 are 2 + 2; 5 are 3 + 2 with the last two widened.
 */
export function tileSpans(n) {
  if (n <= 0) return [];
  const perRow = n <= 3 ? n : n === 4 ? 2 : 3;
  const spans = [];
  for (let i = 0; i < n; i++) {
    const rowStart = Math.floor(i / perRow) * perRow;
    const inRow = Math.min(perRow, n - rowStart);
    spans.push(6 / inRow);
  }
  return spans;
}

const VERB_ICONS = { give: IconGift, pools: IconUsersGroup, save: IconPigMoney, invest: IconChartLine, cashout: IconCash, remote: IconDeviceTv };

/** What the cheapest game time costs, in words: "15 minutes costs 16 silver coins or 2 gold coins". */
export function cheapestTime(bank) {
  const offers = (bank.catalogue || []).filter((o) => o.kind === 'metered' && Number.isFinite(o.units?.minutes) && (o.quotes || []).length);
  if (!offers.length) return null;
  const o = offers.reduce((a, b) => (a.units.minutes <= b.units.minutes ? a : b));
  const prices = o.quotes.map((q) => amountText(bank, q.currency, priceCoins(q.amount)));
  return `${minutesText(o.units.minutes)} costs ${prices.join(' or ')}`;
}

const DAY_MS = 86400000;
/** "Today", "Yesterday", or "Thursday, Nov 27" for a history day. */
export function dayLabel(iso, now = Date.now()) {
  const d = new Date(iso); const t = new Date(now);
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(t) - startOf(d)) / DAY_MS);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}
const timeText = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** History lines grouped by the day they happened, newest first. */
export function historyByDay(history, now = Date.now()) {
  const groups = [];
  for (const h of history || []) {
    const label = Number.isFinite(Date.parse(h.at)) ? dayLabel(h.at, now) : 'Earlier';
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(h); else groups.push({ label, items: [h] });
  }
  return groups;
}

export default function Home({ bank, onGo, screenLabel, confirm, canRemote = false, now = null }) {
  const metered = Object.entries(bank.products || {}).filter(([, p]) => p?.kind === 'metered');
  const verbs = [
    ...(canRemote ? [{ id: 'remote', label: 'Play on another screen' }] : []),
    ...TABS.filter((t) => bank.features?.[t.feature]),
  ];
  const playing = (bank.grants || []).map((g) => {
    const me = (g.participants || []).find((p) => p.person === bank.person);
    return { id: g.id, device: g.device, min: msToMinutes(me?.remainingMs ?? g.remainingMs) };
  });
  const price = cheapestTime(bank);
  const spans = tileSpans(verbs.length);
  const days = historyByDay((bank.history || []).slice(0, 20), now ?? Date.now());

  return (
    <div className="bank-home">
      <section className="bank-time-card" aria-label="Game time">
        {metered.map(([id, p]) => (
          <div key={id} className="bank-time-card__figure" data-testid={`time-${id}`}>
            <span className="bank-time-card__label">{p.label || 'Game time'} left</span>
            <span className="bank-time-card__n">{minutesText(p.available)}</span>
          </div>
        ))}
        {price && <p className="bank-time-card__price">{price}</p>}
        {playing.map((g) => (
          <p key={g.id} className="bank-time-card__playing">Playing on {screenLabel(g.device)}: {minutesText(g.min)} left</p>
        ))}
        {(bank.approvalsWaiting || []).length > 0 && (
          <p className="bank-note">Waiting for a grown-up to say yes: {bank.approvalsWaiting.length}</p>
        )}
        <Button variant="primary" className="bank-primary" onClick={() => onGo('buy')}>Buy game time</Button>
        <Games bank={bank} confirm={confirm} screenLabel={screenLabel} />
      </section>

      {verbs.length > 0 && (
        <nav className="bank-tiles" aria-label="More">
          {verbs.map((v, i) => {
            const Icon = VERB_ICONS[v.id];
            return (
              <Button key={v.id} variant="plain" className="bank-tile" data-verb={v.id} style={{ gridColumn: `span ${spans[i]}` }} aria-label={v.label} onClick={() => onGo(v.id)}>
                {Icon && <span className="bank-tile__medal" aria-hidden="true"><Icon className="bank-tile__icon" stroke={1.9} /></span>}
                <span className="bank-tile__name">{v.label}</span>
                <span className="bank-tile__hint">{verbHint(v.id, bank)}</span>
              </Button>
            );
          })}
        </nav>
      )}

      <section className="bank-history" aria-label="What happened">
        <div className="bank-history__head">
          <h3>What happened</h3>
          <WeekStatement bank={bank} />
        </div>
        {days.length === 0
          ? <Empty>Nothing yet.</Empty>
          : days.map((d) => (
            <div key={d.label} className="bank-history__day">
              <h4 className="bank-history__date">{d.label}</h4>
              <ul>
                {d.items.map((h) => (
                  <li key={h.id}>
                    <span className="bank-history__time">{Number.isFinite(Date.parse(h.at)) ? timeText(h.at) : ''}</span>
                    <span className="bank-history__amount">
                      {Object.entries(h.amounts || {}).map(([c, delta]) => (
                        <span key={c} className={`bank-history__leg bank-history__leg--${c}${delta < 0 ? ' is-out' : ''}`}>
                          <CurrencyIcon currency={c} size="1.1em" label={coinWord(bank, c)} />
                          {delta < 0 ? '\u2212' : '+'}{signedWhole(delta)}
                        </span>
                      ))}
                    </span>
                    <span className="bank-history__what">{h.what || h.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </section>
    </div>
  );
}

/** A ledger leg as whole coins; a real amount under one coin reads "<1", never 0. */
function signedWhole(d) {
  const w = wholeCoins(Math.abs(d));
  return w === 0 && Math.abs(d) > 0 ? '<1' : w;
}

/** This week, from the statement's figures: "This week you earned [41 silver coins] [4 gems]", and a print button. */
function WeekStatement({ bank }) {
  const [note, setNote] = useState(null);
  const statement = bank.statement;
  if (!statement) return null;
  const earned = Object.entries(statement.rows?.earned || {}).filter(([, v]) => wholeCoins(v) > 0);
  const lines = statement.lines || [];
  // The earned figures show as coin tiles; every other line (spent, gave away,
  // put away, interest…) still reads in words after them.
  const otherLines = lines.filter((l) => !/^Earned\b/.test(l));
  const print = async () => {
    setNote('Printing…');
    const r = await marketApi.printStatement(bank.person);
    setNote(r.ok ? 'Your week is printing.' : r.message);
  };
  return (
    <div className="bank-week" aria-label="This week">
      {earned.length > 0
        ? (
          <>
          <p className="bank-week__line">
            This week you earned
            {currencyList(bank).filter((c) => earned.some(([k]) => k === c)).map((c) => {
              const n = wholeCoins(statement.rows.earned[c]);
              return <CoinTile key={c} currency={c} n={n} word={coinWord(bank, c, n)} size="sm" />;
            })}
          </p>
          {otherLines.map((l) => <p key={l} className="bank-week__line">{l}</p>)}
          </>
        )
        : <p className="bank-week__line">{lines.length ? lines.join('. ') : 'Nothing moved this week yet.'}</p>}
      {lines.length > 0 && (
        <Button variant="plain" className="bank-link" onClick={print}>
          <IconPrinter aria-hidden="true" stroke={1.75} /> Print my week
        </Button>
      )}
      {note && <p className="bank-week__note" role="status">{note}</p>}
    </div>
  );
}
