/**
 * One child's bank, laid out for a TV across the garage. The hero is what the
 * child owns: their coins, big (the header leaves them off on Home), and their
 * game time as a clock with its price in coins and Buy time. Under it, the
 * other things the household has switched on (features.*) as picture tiles,
 * then today's coins as pictures; earlier days open on a tap.
 * Design: ops:docs/superpowers/specs/2026-11-29-garage-bank-deslopify-design.md (v4)
 */
import { useEffect, useMemo, useState } from 'react';
import getLogger from '@/lib/logging/Logger.js';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { IconPrinter } from '@tabler/icons-react';
import { Amount, CoinTile, CurrencyIcon, Empty, Face, useTicker } from '../components.jsx';
import { ClockPic, VerbPic, SourceIcon, shortWhat } from '../pictures.jsx';
import { coinWord, currencyList, currencyName, minutesText, msToMinutes, priceCoins, wholeCoins } from '../bankFormat.js';

/** The verbs, in a child's words: what each does, not the banking noun. */
export const TABS = [
  { id: 'give', label: 'Give', feature: 'transfers' },
  { id: 'pools', label: 'Save together', feature: 'pools' },
  { id: 'save', label: 'Save', feature: 'savings' },
  { id: 'invest', label: 'Companies', feature: 'investing' },
  { id: 'cashout', label: 'Get dollars', feature: 'cashOut' },
];
/** Verbs that move coins, so a paused household closes them. */
export const SPENDS = new Set(['shop', 'give', 'pools', 'save', 'invest', 'cashout', 'remote']);

/** The shop sells more than time (a dessert, a movie night): then it gets its own tile. */
export const sellsTreats = (bank) => (bank.catalogue || []).some((o) => !Number.isFinite(o.units?.minutes));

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

/** What each verb is for, in one to three words, from what the child already has there. */
export function verbHint(id, bank) {
  const n = (list) => (Array.isArray(list) ? list.length : 0);
  if (id === 'shop') return 'Treats and time';
  if (id === 'give') return 'Send coins';
  if (id === 'pools') return n(bank.pools) ? `${n(bank.pools)} going` : 'With others';
  if (id === 'save') return n(bank.deposits) ? `${n(bank.deposits)} growing` : 'Get extra back';
  if (id === 'invest') return n(bank.positions) ? `You own ${n(bank.positions)}` : 'Own a piece';
  if (id === 'cashout') return 'Coins to dollars';
  if (id === 'remote') return 'On a TV';
  return '';
}

/**
 * Column spans on a 6-column grid so a row of cards never leaves a hole: up to
 * 3 share one row; 4 are 2 + 2; 5 are 3 + 2 with the last two widened.
 */
export function tileSpans(n) {
  if (n <= 0) return [];
  const perRow = n <= 3 ? n : n === 4 ? 2 : 3;
  const spans = [];
  for (let i = 0; i < n; i++) {
    const rowStart = Math.floor(i / perRow) * perRow;
    spans.push(6 / Math.min(perRow, n - rowStart));
  }
  return spans;
}

/** The cheapest game time and its prices: { minutes, quotes: [{currency, n}] }. */
export function cheapestTime(bank) {
  const offers = (bank.catalogue || []).filter((o) => o.kind === 'metered' && Number.isFinite(o.units?.minutes) && (o.quotes || []).length);
  if (!offers.length) return null;
  const o = offers.reduce((a, b) => (a.units.minutes <= b.units.minutes ? a : b));
  return { minutes: o.units.minutes, quotes: o.quotes.map((q) => ({ currency: q.currency, n: priceCoins(q.amount) })) };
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

function TimeFigure({ id, p }) {
  const shown = useTicker(Math.floor(Number(p.available) || 0));
  return (
    <div className="bank-time-card__figure" data-testid={`time-${id}`}>
      <span className="bank-time-card__n">{shown}</span>
      <span className="bank-time-card__label">{shown === 1 ? 'minute' : 'minutes'} of {(p.label || 'game time').toLowerCase()}</span>
    </div>
  );
}

function HistoryLine({ bank, h }) {
  return (
    <li className="bank-today__item">
      <SourceIcon what={h.what || h.text} />
      <span className="bank-today__what">{shortWhat(h.what || h.text)}</span>
      <span className="bank-today__amount">
        {Object.entries(h.amounts || {}).map(([c, delta]) => (
          <span key={c} className={`bank-history__leg bank-history__leg--${c}${delta < 0 ? ' is-out' : ''}`}>
            {delta < 0 ? '\u2212' : '+'}{signedWhole(delta)}
            <CurrencyIcon currency={c} size="1.1em" label={coinWord(bank, c)} />
          </span>
        ))}
      </span>
    </li>
  );
}

export default function Home({ bank, onGo, screenLabel, confirm, canRemote = false, now = null }) {
  const [earlier, setEarlier] = useState(false);
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-home' }), []);
  // A paused tile shakes and stays on Home: no trip to a screen that only repeats "paused".
  const [shook, setShook] = useState(null);
  useEffect(() => { if (!shook) return undefined; const t = setTimeout(() => setShook(null), 600); return () => clearTimeout(t); }, [shook]);
  const metered = Object.entries(bank.products || {}).filter(([, p]) => p?.kind === 'metered');
  const verbs = [
    ...(sellsTreats(bank) ? [{ id: 'shop', label: 'Shop' }] : []),
    ...(canRemote ? [{ id: 'remote', label: 'Play on another screen' }] : []),
    ...TABS.filter((t) => bank.features?.[t.feature]),
  ];
  const playing = (bank.grants || []).map((g) => {
    const me = (g.participants || []).find((p) => p.person === bank.person);
    return { id: g.id, device: g.device, min: msToMinutes(me?.remainingMs ?? g.remainingMs) };
  });
  const price = cheapestTime(bank);
  const minutes = metered.reduce((sum, [, p]) => sum + (Number(p.available) || 0), 0);
  const days = historyByDay((bank.history || []).slice(0, 30), now ?? Date.now());
  const today = days.find((d) => d.label === 'Today')?.items || [];
  const before = days.filter((d) => d.label !== 'Today');

  return (
    <div className={`bank-home${earlier ? ' is-earlier' : ''}`}>
      <section className="bank-coins-hero" aria-label="Your coins">
        <div className="bank-coins-hero__tiles">
          {currencyList(bank).map((c) => {
            const n = wholeCoins(bank.balances?.[c] ?? 0);
            return <span key={c} data-testid={`balance-${c}`}><CoinTile currency={c} tick n={n} word={coinWord(bank, c, n)} size="xl" /></span>;
          })}
        </div>
        <WeekStatement bank={bank} />
      </section>

      <section className="bank-time-card" aria-label="Game time">
        <ClockPic minutes={minutes} className="bank-time-card__clock" />
        <div className="bank-time-card__side">
          {metered.map(([id, p]) => <TimeFigure key={id} id={id} p={p} />)}
          {playing.map((g) => (
            <p key={g.id} className="bank-time-card__playing">Playing on {screenLabel(g.device)}: {minutesText(g.min)} left</p>
          ))}
          {(bank.approvalsWaiting || []).length > 0 && (
            <p className="bank-note">Waiting for a grown-up to say yes: {bank.approvalsWaiting.length}</p>
          )}
          {/* Paused: the button still opens the shop to look, and says it is paused like the tiles do. */}
          <Button variant={bank.paused ? 'secondary' : 'primary'} className={`bank-primary${bank.paused ? ' is-closed' : ''}`} onClick={() => onGo('buy')}>
            {bank.paused ? 'Game time (paused)' : 'Buy game time'}
          </Button>
          {price && (
            <p className="bank-time-card__price" aria-label="Price">
              {minutesText(price.minutes)} =
              {price.quotes.map((q, i) => (
                <span key={q.currency} className="bank-time-card__quote">
                  {i > 0 && <span className="bank-time-card__or">or</span>}
                  <Amount currency={q.currency} n={q.n} name={currencyName(bank, q.currency)} />
                </span>
              ))}
            </p>
          )}
        </div>
        <Games bank={bank} confirm={confirm} screenLabel={screenLabel} />
      </section>

      {verbs.length > 0 && (
        <nav className="bank-tiles" aria-label="More" style={{ '--tiles': verbs.length }}>
          {verbs.map((v) => {
            const closed = bank.paused && SPENDS.has(v.id);
            return (
              <Button key={v.id} variant="plain" className={`bank-tile${closed ? ' is-closed' : ''}${shook === v.id ? ' is-shaking' : ''}`} data-verb={v.id}
                aria-label={closed ? `${v.label} (paused)` : v.label}
                onClick={() => {
                  // The shop still opens to look, as the game-time button does.
                  if (closed && v.id !== 'shop') { logger.info('bank.home.paused-tile', { verb: v.id }); setShook(v.id); return; }
                  onGo(v.id === 'shop' ? 'buy' : v.id);
                }}>
                <span className="bank-tile__pic" aria-hidden="true"><VerbPic verb={v.id} /></span>
                <span className="bank-tile__name">{v.label}</span>
                <span className="bank-tile__hint">{closed ? 'Paused' : verbHint(v.id, bank)}</span>
              </Button>
            );
          })}
        </nav>
      )}

      <section className="bank-today" aria-label="Today">
        <h3 className="bank-today__title">{earlier ? 'Earlier' : 'Today'}</h3>
        {!earlier && (today.length === 0
          ? <Empty>No coins yet today.</Empty>
          : <ul className="bank-today__list">{today.map((h) => <HistoryLine key={h.id} bank={bank} h={h} />)}</ul>)}
        {earlier && before.map((d) => (
          <div key={d.label} className="bank-today__day">
            <h4 className="bank-today__date">{d.label}</h4>
            <ul className="bank-today__list">{d.items.map((h) => <HistoryLine key={h.id} bank={bank} h={h} />)}</ul>
          </div>
        ))}
        {before.length > 0 && (
          <Button variant="plain" className="bank-link" onClick={() => setEarlier((e) => !e)}>{earlier ? 'Back to today' : 'Earlier days'}</Button>
        )}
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
            This week
            {currencyList(bank).filter((c) => earned.some(([k]) => k === c)).map((c) => {
              const n = wholeCoins(statement.rows.earned[c]);
              return (
                <span key={c} className={`bank-week__chip bank-history__leg--${c}`} aria-label={`earned ${n} ${coinWord(bank, c, n)}`}>
                  +{n} <CurrencyIcon currency={c} size="1.1em" label={coinWord(bank, c, n)} />
                </span>
              );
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
