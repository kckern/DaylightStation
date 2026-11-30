/**
 * The kid-facing Bank (Fitness widget `fitness:bank`, garage kiosk).
 *
 * Door → one child's Home → Buy / Play on another screen / Give / Pools /
 * Save / Invest / Cash out. Every value-moving action goes through the
 * ConfirmSheet, which opens a market intent and waits for a finger at the
 * reader. After `config.idleMs` (45 s) without a touch the bank returns to the
 * Door so balances do not stay on a shared screen; the last 10 s count down on
 * screen and any touch keeps it open.
 *
 * Config (the widget's `config` prop, all optional):
 *   people:  [id | {id, name}]   faces on the Door and people to give to
 *
 * Props: `initialPerson` opens that child's bank at once (the standalone page).
 * `roster` ([{id, name}]) is the household the host knows (names, and
 * who a child can give to when config.people is empty). The host maps its own
 * state to it; the bank never reads a host's context.
 *   screens: [id | {id, label}]  screens for "Play on another screen"
 *   idleMs:  number              idle return, default 45000
 *   scannerAt: below|left|right  where the fingerprint scanner sits, default below
 *   parentIdleMs: number         grown-up panel idle close, default 60000
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { useBank, useIdle } from './useBank.js';
import { makeNamer, doorPeople, giveTargets } from './people.js';
import { CoinTile, Face, PausedScreen } from './components.jsx';
import { BillPic, GiftPic, JarPic, PoolPic, TvPic } from './pictures.jsx';
import { companyPicture } from './companyPictures.jsx';
import { coinWord, currencyList, wholeCoins } from './bankFormat.js';
import ConfirmSheet from './ConfirmSheet.jsx';
import Door from './screens/Door.jsx';
import Home from './screens/Home.jsx';
import Buy from './screens/Buy.jsx';
import Remote from './screens/Remote.jsx';
import Give from './screens/Give.jsx';
import Pools from './screens/Pools.jsx';
import Save from './screens/Save.jsx';
import Invest from './screens/Invest.jsx';
import CashOut from './screens/CashOut.jsx';
import ParentPanel from './screens/ParentPanel.jsx';
import './Bank.scss';

export const IDLE_MS = 45000;

/** Coin-moving screens: while spending is paused each shows its picture and one line instead of its form. */
const PAUSED_PICTURES = {
  give: { title: 'Give', picture: () => <GiftPic /> },
  pools: { title: 'Save together', picture: () => <PoolPic /> },
  save: { title: 'Save', picture: () => <JarPic amount={12} currency="gold" /> },
  invest: { title: 'Companies', picture: () => companyPicture({ name: '500 biggest companies' }) },
  cashout: { title: 'Get dollars', picture: () => <BillPic usd={1} /> },
  remote: { title: 'Play on another screen', picture: () => <TvPic /> },
};

function normalizeScreens(list, here) {
  return (Array.isArray(list) ? list : [])
    .map((s) => (typeof s === 'string' ? { id: s, label: s } : { id: s?.id, label: s?.label || s?.name || s?.id }))
    .filter((s) => s.id && s.id !== here);
}

export default function BankApp({ config = {}, roster = [], deviceId = null, initialPerson = null, onMount }) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank' }), []);
  // `initialPerson`: the standalone page's `/app/bank/<id>` opens straight into that bank.
  const [person, setPerson] = useState(initialPerson || null);
  const [screen, setScreen] = useState('home');
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState(false);
  const [grownUp, setGrownUp] = useState(false);
  const { bank, error, refresh } = useBank(person);

  const nameOf = useMemo(() => makeNamer(config, roster), [config, roster]);
  const people = useMemo(() => doorPeople(config), [config]);
  const screens = useMemo(() => normalizeScreens(config?.screens, deviceId), [config, deviceId]);
  const targets = useMemo(() => giveTargets(config, roster, person), [config, roster, person]);

  useEffect(() => {
    logger.info('bank.mounted', { deviceId, people: people.length, screens: screens.length });
    onMount?.();
    return () => logger.info('bank.unmounted', { deviceId });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = useCallback((reason) => {
    logger.info('bank.closed', { person, reason });
    setPerson(null); setScreen('home'); setSheet(null); setBusy(false);
  }, [logger, person]);

  const { bump, left } = useIdle({ armed: !!person && !busy, ms: Number(config?.idleMs) > 0 ? Number(config.idleMs) : IDLE_MS, onIdle: () => close('idle') });

  // Whether children see the countdown and stay, or let it close: the idle question the audit asked.
  const counting = left != null;
  useEffect(() => { if (counting) logger.info('bank.idle.countdown', { person }); }, [counting]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = useCallback((id, how) => {
    logger.info('bank.opened', { person: id, how });
    setPerson(id); setScreen('home'); setSheet(null);
  }, [logger]);

  // Info, not debug: which screens children actually use is the question the
  // next design pass needs answered.
  const go = useCallback((s) => { logger.info('bank.screen', { person, screen: s }); setScreen(s); }, [logger, person]);
  // Each confirm is a new sheet (a refusal's "pay with gold instead" opens a fresh one).
  const confirm = useCallback((props) => setSheet({ ...props, sheetKey: Date.now() }), []);
  const sheetDone = useCallback(() => { setSheet(null); refresh(); }, [refresh]);
  // The server said done: refresh now, so the header counts to the new balance under the ceremony.
  const sheetSettled = useCallback(() => { refresh(); }, [refresh]);
  const sheetCancel = useCallback(() => { setSheet(null); refresh(); }, [refresh]);

  if (grownUp) {
    const ms = Number(config?.parentIdleMs) > 0 ? Number(config.parentIdleMs) : undefined;
    return <ParentPanel people={people} screens={screens} nameOf={nameOf} idleMs={ms} onClose={() => setGrownUp(false)} />;
  }
  if (!person) {
    return <div className="bank-app"><Door people={people} nameOf={nameOf} onOpen={open} onGrownUp={() => setGrownUp(true)} scannerAt={config?.scannerAt || 'below'} /></div>;
  }

  const common = { bank, person, nameOf, confirm, onBack: () => go('home'), onGo: go };
  const screenLabel = (id) => screens.find((s) => s.id === id)?.label || id;
  let body = null;
  if (error && !bank) {
    body = (
      <div className="bank-screen">
        <p className="bank-preview is-refused">{error.message || 'The bank is not answering.'}</p>
        <Button variant="primary" onClick={refresh}>Try again</Button>
      </div>
    );
  } else if (!bank) {
    body = <p className="bank-loading" role="status">Opening your bank…</p>;
  } else if (bank.paused && PAUSED_PICTURES[screen]) {
    body = <PausedScreen title={PAUSED_PICTURES[screen].title} picture={PAUSED_PICTURES[screen].picture()} onBack={() => go('home')} />;
  } else if (screen === 'buy') body = <Buy {...common} />;
  else if (screen === 'remote') body = <Remote {...common} screens={screens} />;
  else if (screen === 'give') body = <Give {...common} targets={targets} />;
  else if (screen === 'pools') body = <Pools {...common} />;
  else if (screen === 'save') body = <Save {...common} />;
  else if (screen === 'invest') body = <Invest {...common} />;
  else if (screen === 'cashout') body = <CashOut {...common} />;
  else body = <Home bank={bank} onGo={go} screenLabel={screenLabel} confirm={confirm} canRemote={screens.length > 0} />;

  const onHome = !!bank && screen === 'home' && !(error && !bank);
  const pausedScreen = !!bank?.paused && !!PAUSED_PICTURES[screen];
  // Said once, here, for every screen: never a form a child fills in only to be told no.
  const banner = pausedScreen ? null : bank && (bank.mode === 'off' || bank.configValid === false)
    ? 'The bank is closed right now. You can look, but nothing can change.'
    : bank?.paused ? 'Spending is paused. Ask a grown-up.'
      : bank?.mode === 'dry-run' ? 'Practice mode: nothing really changes yet.' : null;

  return (
    <div className="bank-app" onPointerDownCapture={bump} onKeyDownCapture={bump}>
      <header className={`bank-head${sheet ? ' is-under-sheet' : ''}`}>
        <Face id={person} name={bank?.name || nameOf(person)} size="md" />
        <h1 className="bank-head__name">{bank?.name || nameOf(person)}&rsquo;s bank</h1>
        {/* Home shows the coins big as its hero; every other screen keeps them here. */}
        {bank && !onHome && (
          <div className="bank-head__balances" aria-label="Your coins">
            {currencyList(bank).map((c) => (
              <span key={c} data-testid={`balance-${c}`}>
                <CoinTile currency={c} tick size="sm" n={wholeCoins(bank.balances?.[c] ?? 0)} word={coinWord(bank, c, wholeCoins(bank.balances?.[c] ?? 0))} />
              </span>
            ))}
          </div>
        )}
        <Button variant="secondary" className="bank-done" onClick={() => close('done')}>Done</Button>
      </header>
      {banner && <p className={`bank-banner${bank?.paused && bank.mode !== 'off' && bank.configValid !== false ? ' bank-banner--paused' : ''}`} role="status">{banner}</p>}
      <main className="bank-body">{body}</main>
      {sheet && (
        <ConfirmSheet key={sheet.sheetKey} {...sheet} bank={bank} scannerAt={config?.scannerAt || 'below'} nameOf={nameOf} onDone={sheetDone} onCancel={sheetCancel} onSettled={sheetSettled} onBusyChange={setBusy} />
      )}
      {left != null && (
        <div className="bank-idle" role="alert">
          <p className="bank-idle__n">{left}</p>
          <p className="bank-idle__text">Your bank closes in {left} {left === 1 ? 'second' : 'seconds'}. Touch anywhere to keep it open.</p>
        </div>
      )}
    </div>
  );
}
