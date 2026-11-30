/**
 * The kid Bank on its own page (`/app/bank`, `/app/bank/<id>`), outside the
 * Fitness frame: for testing and looking at it in an ordinary browser.
 *
 * There is no fingerprint reader here, so the Door shows the household's
 * faces (from `GET /economy/market/people`) and `/app/bank/<id>` opens that
 * child's bank at once. Reading a bank needs no finger. Moving coins still
 * does: every confirm sheet waits for a finger at the garage reader, so this
 * page cannot spend, give or cash out anything on its own.
 */
import { useEffect, useMemo, useState } from 'react';
import getLogger from '@/lib/logging/Logger.js';
import { marketApi } from '../market/marketApi.js';
import { BankIdentityProvider } from './identityContext.js';
import BankApp from './BankApp.jsx';
import './StandaloneBank.scss';

export default function StandaloneBank({ person = null }) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-standalone' }), []);
  const [roster, setRoster] = useState(null);

  useEffect(() => {
    let live = true;
    marketApi.people().then((r) => {
      if (!live) return;
      if (!r.ok) logger.warn('bank.standalone.people-failed', { code: r.code });
      setRoster(r.ok && Array.isArray(r.value) ? r.value : []);
    });
    logger.info('bank.standalone.mounted', { person });
    return () => { live = false; };
  }, [logger, person]);

  return (
    <div className="bank-standalone">
      {roster && (
        <BankIdentityProvider value={null}>
          <BankApp config={{ people: roster }} roster={roster} deviceId="browser" initialPerson={person} />
        </BankIdentityProvider>
      )}
    </div>
  );
}
