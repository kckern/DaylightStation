/**
 * The Door: nobody's balances show until a child is chosen. A finger at the
 * reader opens that child's bank (an identify lock: any recognized finger).
 * The faces from `config.people`, when listed, open a bank by tap; coins still
 * only move with a finger on the confirm sheet.
 */
import { useEffect, useMemo } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import CoinIcon from '@/lib/icons/CoinIcon.jsx';
import { useBankIdentity } from '../identityContext.js';
import { Face } from '../components.jsx';

export default function Door({ people = [], nameOf, onOpen }) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-door' }), []);
  const identity = useBankIdentity();

  useEffect(() => {
    if (!identity?.registerIdentify) return undefined;
    let live = true;
    const arm = () => Promise.resolve(identity.registerIdentify('bank-open')).then((v) => {
      if (!live) return;
      if (v?.matched && v.userId) { logger.info('bank.door.finger', { person: v.userId }); onOpen(v.userId, 'finger'); }
      else if (v?.reason !== 'cancelled') arm();
    }).catch((err) => logger.warn('bank.door.identify-failed', { message: err?.message }));
    arm();
    return () => { live = false; identity.clearUnlock?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.registerIdentify]);

  const state = identity?.unlockState;
  return (
    <div className="bank-door">
      <CoinIcon metal="gold" size="5rem" />
      <h1 className="bank-door__title">Touch the reader to open your bank</h1>
      {state === 'denied' && <p className="bank-door__note" role="status">The reader does not know that finger. Try another one.</p>}
      {state === 'preparing' && <p className="bank-door__note" role="status">Getting the reader ready…</p>}
      {!identity && <p className="bank-door__note">The reader is not connected here.</p>}
      {people.length > 0 && (
        <div className="bank-door__faces" aria-label="Or tap your face">
          {people.map((id) => (
            <Button key={id} variant="plain" className="bank-door__face" aria-label={`Open ${nameOf(id)}'s bank`}
              onClick={() => { logger.info('bank.door.tap', { person: id }); onOpen(id, 'tap'); }}>
              <Face id={id} name={nameOf(id)} size="lg" />
              <span>{nameOf(id)}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
