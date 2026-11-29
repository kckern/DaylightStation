import { CallLeaseService } from './application/CallLeaseService.mjs';
import { SecureHomelineIdentityIssuer } from './adapters/SecureHomelineIdentityIssuer.mjs';
export function createHomelineLease({ deviceService, wakeAndLoadService, logger, clock, scheduler }) {
  // Event-driven module: a boot line tells an idle week from one it never started.
  logger?.info?.('homeline.ready', { wake: !!wakeAndLoadService });
  return new CallLeaseService({ deviceService, wakeAndLoadService, logger, clock, scheduler, identityIssuer: new SecureHomelineIdentityIssuer() });
}
