import { useEffect } from 'react';
import { useBankIdentity } from './identityContext.js';

/**
 * Hold an identify lock on the host's fingerprint identity while `active`,
 * re-armed after every match. The scan itself reaches the market intent on the
 * server; the lock only tells the host that a finger here is expected, so an
 * admin finger is not read as the host's emergency gesture.
 */
export function useIdentifyHold(active, lock) {
  const identity = useBankIdentity();
  useEffect(() => {
    if (!active || !identity?.registerIdentify) return undefined;
    let live = true;
    const arm = () => Promise.resolve(identity.registerIdentify(lock))
      .then((v) => { if (live && v?.matched) arm(); })
      .catch(() => {});
    arm();
    return () => { live = false; identity.clearUnlock?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, lock]);
}
