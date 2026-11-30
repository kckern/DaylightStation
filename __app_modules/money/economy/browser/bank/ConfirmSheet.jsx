/**
 * Every value-moving action ends here: a summary, "Yes", then a finger at the
 * reader. The bank never trusts a tap: the server only moves coins once the
 * intent's parties have each touched the reader. Two-finger actions (a gift)
 * show whose turn it is.
 *
 * While the intent waits, an identify lock is held on the Fitness identity
 * provider. Without it, an admin finger at the reader reads as the emergency
 * gesture; with it, the provider treats the scan as unlock context. The scan
 * itself reaches the intent on the server.
 */
import { useEffect, useMemo, useRef } from 'react';
import { playCoinCue } from '@/lib/economy/coinCeremonyAudio.js';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { useMarketIntent } from '../market/useMarketIntent.js';
import { useBankIdentity } from './identityContext.js';
import { Face, CurrencyIcon } from './components.jsx';
import { FingerPic, ScannerArrow } from './pictures.jsx';

/** The household coin cue (media mount), the one School's coin ceremony plays. */
export const COIN_SOUND = 'school/_ux/coin.mp3';

/** How many coins fly: the true number moved, one to nine. */
export const burstCount = (n) => Math.max(1, Math.min(9, Math.round(Number(n) || 1)));

/**
 * Coins flying between the header and the sheet's picture: `flow` 'spend'
 * comes down from the header's coins and lands on the picture, 'gain' rises
 * from it. They start once the title has popped, and curve outside it.
 */
function CoinBurst({ currency = 'gold', flow = 'spend', count = 9 }) {
  const n = burstCount(count);
  return (
    <span className={`bank-burst bank-burst--${flow}`} aria-hidden="true">
      {Array.from({ length: n }, (_, i) => i).map((i) => (
        <span key={i} className="bank-burst__coin" style={{ '--i': i }}><CurrencyIcon currency={currency} size="2.2em" /></span>
      ))}
    </span>
  );
}

export default function ConfirmSheet({
  request, title, lines = [], confirmLabel = 'Yes, do it', nameOf, renderResult, onDone, onCancel, onBusyChange,
  doneTitle = 'Done!', picture = null, flow = 'spend', coin = null, coins = 9, onSettled = null, nextStep = null, sound = COIN_SOUND,
  renderAfter = null, bank = null, scannerAt = 'below',
}) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-confirm' }), []);
  const { start, cancel, phase, intent, error, result, waitingFor } = useMarketIntent();
  const identity = useBankIdentity();
  const reported = useRef(null);

  const busy = phase === 'opening' || phase === 'waiting';
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  // Hold an identify lock while a finger is expected (see header).
  useEffect(() => {
    if (phase !== 'waiting' || !identity?.registerIdentify) return undefined;
    let live = true;
    const arm = () => Promise.resolve(identity.registerIdentify('bank-confirm'))
      .then((v) => { if (live && v?.matched) arm(); })
      .catch(() => {});
    arm();
    return () => { live = false; identity.clearUnlock?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    if (!['done', 'failed', 'refused', 'expired'].includes(phase) || reported.current === phase) return;
    reported.current = phase;
    const data = { action: request.action, owner: request.owner, phase, code: error?.code || null };
    if (phase === 'done') {
      logger.info('bank.intent.done', data);
      if (sound) playCoinCue({ sound });
      onSettled?.(result);
    } else logger.warn('bank.intent.not-done', data);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, error, request, logger]);

  const go = () => { reported.current = null; logger.info('bank.intent.start', { action: request.action, owner: request.owner }); start(request); };
  const back = async () => { if (busy) { logger.info('bank.intent.cancelled', { action: request.action }); await cancel(); } onCancel?.(); };

  const parties = intent?.parties || [request.owner];
  const second = waitingFor && parties.length > 1 && waitingFor !== parties[0];
  const who = waitingFor || request.owner;
  const failed = phase === 'failed' || phase === 'refused' || phase === 'expired';
  const heading = phase === 'done' ? doneTitle : failed ? 'Nothing changed' : title;
  const next = failed && phase !== 'expired' && nextStep ? nextStep(error) : null;

  return (
    <div className={`bank-sheet bank-sheet--${phase}`} role="dialog" aria-label={heading}>
      <div className="bank-sheet__card">
        {phase === 'done' && <CoinBurst currency={coin || request.currency || 'gold'} flow={flow} count={coins} />}
        <h2 className="bank-sheet__title">{heading}</h2>
        {picture && phase !== 'waiting' && !failed && <div className={`bank-sheet__pic${phase === 'done' ? ' is-done' : ''}`}>{picture}</div>}

        {(phase === 'idle' || phase === 'opening') && (
          <>
            {lines.map((l, i) => <p key={i} className="bank-sheet__line">{l}</p>)}
            <div className="bank-sheet__actions">
              <Button variant="secondary" onClick={back}>Back</Button>
              <Button variant="primary" busy={phase === 'opening'} onClick={go}>{confirmLabel}</Button>
            </div>
          </>
        )}

        {phase === 'waiting' && (
          <div className="bank-sheet__finger" data-testid="bank-waiting">
            <div className="bank-sheet__who">
              <Face id={who} name={nameOf?.(who)} size="lg" />
              <FingerPic />
            </div>
            <p className="bank-sheet__big">
              {second ? `Now ${nameOf?.(who) || who}, put your finger on the scanner` : `${nameOf?.(who) || who}, put your finger on the scanner`}
            </p>
            {parties.length > 1 && (
              <ol className="bank-sheet__turns" aria-label="Whose turn">
                {parties.map((p) => (
                  <li key={p} className={(intent?.confirmed || []).includes(p) ? 'is-done' : p === who ? 'is-now' : ''}>
                    <Face id={p} name={nameOf?.(p)} size="sm" /> {nameOf?.(p) || p}
                  </li>
                ))}
              </ol>
            )}
            <Button variant="secondary" onClick={back}>Cancel</Button>
          </div>
        )}

        {phase === 'done' && (
          <div className="bank-sheet__done" data-testid="bank-done">
            {/* What arrived, counting up as the bank refreshes (e.g. the game time now). */}
            {renderAfter && bank ? renderAfter(bank, result) : null}
            {renderResult ? renderResult(result) : null}
            <Button variant="primary" onClick={() => onDone?.(result)}>Back to my bank</Button>
          </div>
        )}

        {failed && (
          <div className="bank-sheet__failed" data-testid="bank-failed">
            <p className="bank-sheet__big">
              {phase === 'expired' ? 'Time ran out before a finger reached the scanner.' : (error?.message || 'That did not work.')}
            </p>
            {next?.text && <p className="bank-sheet__line">{next.text}</p>}
            <div className="bank-sheet__actions">
              <Button variant="secondary" onClick={() => onCancel?.()}>Back</Button>
              {phase === 'expired' && <Button variant="primary" onClick={go}>Try again</Button>}
              {next?.label && next.run && <Button variant="primary" onClick={next.run}>{next.label}</Button>}
            </div>
          </div>
        )}
      </div>
      {/* Where coins move, a finger has to leave the screen: point at the scanner itself. */}
      {phase === 'waiting' && <div className={`bank-sheet__arrow is-${scannerAt}`} aria-hidden="true"><ScannerArrow side={scannerAt} /></div>}
    </div>
  );
}
