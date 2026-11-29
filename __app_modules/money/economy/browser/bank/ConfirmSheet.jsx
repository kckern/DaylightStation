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
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { useMarketIntent } from '../market/useMarketIntent.js';
import { useBankIdentity } from './identityContext.js';
import { Face } from './components.jsx';

export default function ConfirmSheet({ request, title, lines = [], confirmLabel = 'Yes, do it', nameOf, renderResult, onDone, onCancel, onBusyChange }) {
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
    if (phase === 'done') logger.info('bank.intent.done', data);
    else logger.warn('bank.intent.not-done', data);
  }, [phase, error, request, logger]);

  const go = () => { reported.current = null; logger.info('bank.intent.start', { action: request.action, owner: request.owner }); start(request); };
  const back = async () => { if (busy) { logger.info('bank.intent.cancelled', { action: request.action }); await cancel(); } onCancel?.(); };

  const parties = intent?.parties || [request.owner];
  const second = waitingFor && parties.length > 1 && waitingFor !== parties[0];
  const who = waitingFor || request.owner;

  return (
    <div className="bank-sheet" role="dialog" aria-label={title}>
      <div className="bank-sheet__card">
        <h2 className="bank-sheet__title">{title}</h2>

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
            <Face id={who} name={nameOf?.(who)} size="lg" />
            <p className="bank-sheet__big">
              {second ? `Now ${nameOf?.(who) || who}, touch the reader` : `${nameOf?.(who) || who}, touch the reader to confirm`}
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
            <p className="bank-sheet__big">Done!</p>
            {renderResult ? renderResult(result) : null}
            <Button variant="primary" onClick={() => onDone?.(result)}>OK</Button>
          </div>
        )}

        {(phase === 'failed' || phase === 'refused' || phase === 'expired') && (
          <div className="bank-sheet__failed" data-testid="bank-failed">
            <p className="bank-sheet__big">
              {phase === 'expired' ? 'Time ran out. Nothing changed.' : (error?.message || 'That did not work. Nothing changed.')}
            </p>
            <div className="bank-sheet__actions">
              <Button variant="secondary" onClick={() => onCancel?.()}>OK</Button>
              {phase === 'expired' && <Button variant="primary" onClick={go}>Try again</Button>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
