/**
 * The kid-facing Bank (Fitness widget `fitness:bank`, garage kiosk).
 *
 * Door → one child's Home → Buy / Play on another screen / Give / Pools /
 * Save / Invest / Cash out. Every value-moving action goes through the
 * ConfirmSheet, which opens a market intent and waits for a finger at the
 * reader. After `config.idleMs` (45 s) without a touch the bank returns to the
 * Door so balances do not stay on a shared screen.
 *
 * Config (the widget's `config` prop, all optional):
 *   people:  [id | {id, name}]   faces on the Door and people to give to
 *   screens: [id | {id, label}]  screens for "Play on another screen"
 *   idleMs:  number              idle return, default 45000
 *   parentIdleMs: number         grown-up panel idle close, default 60000
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { useBank, useIdle } from './useBank.js';
import { makeNamer, doorPeople, giveTargets } from './people.js';
import { Face } from './components.jsx';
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

function normalizeScreens(list, here) {
  return (Array.isArray(list) ? list : [])
    .map((s) => (typeof s === 'string' ? { id: s, label: s } : { id: s?.id, label: s?.label || s?.name || s?.id }))
    .filter((s) => s.id && s.id !== here);
}

export default function BankApp({ config = {}, fitnessContext = null, deviceId = null, onMount }) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank' }), []);
  const [person, setPerson] = useState(null);
  const [screen, setScreen] = useState('home');
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState(false);
  const [grownUp, setGrownUp] = useState(false);
  const { bank, error, refresh } = useBank(person);

  const nameOf = useMemo(() => makeNamer(config, fitnessContext), [config, fitnessContext]);
  const people = useMemo(() => doorPeople(config), [config]);
  const screens = useMemo(() => normalizeScreens(config?.screens, deviceId), [config, deviceId]);
  const targets = useMemo(() => giveTargets(config, fitnessContext, person), [config, fitnessContext, person]);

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

  const bump = useIdle({ armed: !!person && !busy, ms: Number(config?.idleMs) > 0 ? Number(config.idleMs) : IDLE_MS, onIdle: () => close('idle') });

  const open = useCallback((id, how) => {
    logger.info('bank.opened', { person: id, how });
    setPerson(id); setScreen('home'); setSheet(null);
  }, [logger]);

  const go = useCallback((s) => { logger.debug('bank.screen', { person, screen: s }); setScreen(s); }, [logger, person]);
  const confirm = useCallback((props) => setSheet(props), []);
  const sheetDone = useCallback(() => { setSheet(null); refresh(); }, [refresh]);
  const sheetCancel = useCallback(() => { setSheet(null); refresh(); }, [refresh]);

  if (grownUp) {
    const ms = Number(config?.parentIdleMs) > 0 ? Number(config.parentIdleMs) : undefined;
    return <ParentPanel people={people} screens={screens} nameOf={nameOf} idleMs={ms} onClose={() => setGrownUp(false)} />;
  }
  if (!person) {
    return <div className="bank-app"><Door people={people} nameOf={nameOf} onOpen={open} onGrownUp={() => setGrownUp(true)} /></div>;
  }

  const common = { bank, person, nameOf, confirm, onBack: () => go('home') };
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
  } else if (screen === 'buy') body = <Buy {...common} />;
  else if (screen === 'remote') body = <Remote {...common} screens={screens} />;
  else if (screen === 'give') body = <Give {...common} targets={targets} />;
  else if (screen === 'pools') body = <Pools {...common} />;
  else if (screen === 'save') body = <Save {...common} />;
  else if (screen === 'invest') body = <Invest {...common} />;
  else if (screen === 'cashout') body = <CashOut {...common} />;
  else body = <Home bank={bank} onGo={go} screenLabel={screenLabel} confirm={confirm} />;

  const banner = bank && (bank.mode === 'off' || bank.configValid === false)
    ? 'The bank is closed right now. You can look, but nothing can change.'
    : bank?.mode === 'dry-run' ? 'Practice mode: nothing really changes yet.' : null;

  return (
    <div className="bank-app" onPointerDownCapture={bump} onKeyDownCapture={bump}>
      <header className="bank-head">
        <Face id={person} name={bank?.name || nameOf(person)} size="md" />
        <h1 className="bank-head__name">{bank?.name || nameOf(person)}&rsquo;s bank</h1>
        <Button variant="secondary" onClick={() => close('done')}>Done</Button>
      </header>
      {banner && <p className="bank-banner" role="status">{banner}</p>}
      <main className="bank-body">{body}</main>
      {sheet && (
        <ConfirmSheet key={sheet.title} {...sheet} nameOf={nameOf} onDone={sheetDone} onCancel={sheetCancel} onBusyChange={setBusy} />
      )}
    </div>
  );
}
