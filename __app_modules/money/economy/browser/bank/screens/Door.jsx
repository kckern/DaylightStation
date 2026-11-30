/**
 * The Door: nobody's balances show until a child is chosen. A finger at the
 * reader opens that child's bank (an identify lock: any recognized finger).
 * The faces from `config.people`, when listed, open a bank by tap; coins still
 * only move with a finger on the confirm sheet. The most-seen screen in the
 * bank, so it is a picture first: a fingertip pressing the scanner, pulsing,
 * shaking when the reader does not know the finger. The drawing is not the
 * scanner: a touch on it makes the arrow to the real one jump (and is logged,
 * so the count says whether the picture misleads).
 */
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { useBankIdentity } from '../identityContext.js';
import { marketApi } from '../../market/marketApi.js';
import { Face } from '../components.jsx';
import { FingerPic, ScannerArrow } from '../pictures.jsx';
import { CurrencyIcon } from '../components.jsx';

/**
 * `scannerAt` is where the physical scanner sits relative to the screen
 * (`config.scannerAt`: below, left or right); the Door points at it.
 */
export default function Door({ people = [], nameOf, onOpen, onGrownUp = null, scannerAt = 'below' }) {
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

  // Tell the backend a finger is expected here: an identify-anyone intent held
  // while the door is open (renewed as it expires). Without it, a child who
  // holds no fitness locks would count as a failed scan toward the reader's
  // abuse lockdown when opening their own bank.
  // Only where there is a reader: a browser (no identity) must not tell the
  // garage reader to expect a finger, or a touch there would open a bank here.
  const hasReader = !!identity?.registerIdentify;
  useEffect(() => {
    if (!hasReader) return undefined;
    let live = true; let current = null; let timer = null;
    const open = async () => {
      const r = await marketApi.openIntent({ owner: '*', action: 'identify', details: { device: 'bank-door' } });
      if (!live) { if (r.ok) marketApi.cancelIntent(r.value.id); return; }
      if (!r.ok) { logger.warn('bank.door.expect-failed', { code: r.code }); return; }
      current = r.value.id;
      const ttl = Math.min(55000, Math.max(5000, Date.parse(r.value.expiresAt) - Date.now() - 2000));
      timer = setTimeout(open, ttl);
    };
    open();
    return () => { live = false; clearTimeout(timer); if (current) marketApi.cancelIntent(current); };
  }, [logger, hasReader]);

  const state = identity?.unlockState;
  // A touch on the drawing: "down here", the arrow jumps and grows for a moment.
  const [poked, setPoked] = useState(0);
  useEffect(() => { if (!poked) return undefined; const t = setTimeout(() => setPoked(0), 1400); return () => clearTimeout(t); }, [poked]);
  const poke = () => { logger.info('bank.door.picture-touch', { scannerAt }); setPoked(Date.now()); };
  return (
    <div className={`bank-door is-scanner-${scannerAt}`}>
      <div className="bank-door__coins" aria-hidden="true">
        {['silver', 'gold', 'gems'].map((c) => <CurrencyIcon key={c} currency={c} size="5em" />)}
      </div>
      {(hasReader || people.length === 0) && (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <div className="bank-door__pad" onPointerDown={hasReader ? poke : undefined} aria-hidden="true">
          <FingerPic state={state === 'denied' || state === 'preparing' ? state : null} />
        </div>
      )}
      {/* No reader (a grown-up's browser): faces are the way in. */}
      <h1 className="bank-door__title">{hasReader || people.length === 0 ? 'Your bank: put your finger on the scanner' : 'Tap your face to open your bank'}</h1>
      {state === 'denied' && <p className="bank-door__note is-denied" role="status">That finger is not known. Try the finger you set up.</p>}
      {state === 'preparing' && <p className="bank-door__note" role="status">Getting ready…</p>}
      {!identity && <p className="bank-door__note">{people.length ? 'Coins move only with a finger on the garage scanner.' : 'The finger scanner is not connected here.'}</p>}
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
      {hasReader && <div key={poked || 'still'} className={`bank-door__arrow${poked ? ' is-poked' : ''}`}><ScannerArrow side={scannerAt} /></div>}
      {onGrownUp && (
 <Button variant="secondary" className="bank-door__grownup" onClick={() => { logger.info('bank.door.grown-up'); onGrownUp(); }}>Grown-up</Button>
      )}
    </div>
  );
}
