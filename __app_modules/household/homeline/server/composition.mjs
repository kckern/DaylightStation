import { CallLeaseService } from './application/CallLeaseService.mjs';
import { CallVolumeHold } from './application/CallVolumeHold.mjs';
import { SecureHomelineIdentityIssuer } from './adapters/SecureHomelineIdentityIssuer.mjs';
/**
 * @param {object} deps
 * @param {{volumeState:Function, volume:Function}} [deps.volumeService] the device fleet
 *   service behind /api/v1/device/:id/volume; when given, the server holds the TV volume
 *   around a call (duck to 5, restore on end or TV heartbeat loss).
 */
export function createHomelineLease({ deviceService, wakeAndLoadService, volumeService = null, logger, clock, scheduler }) {
  // Event-driven module: a boot line tells an idle week from one it never started.
  logger?.info?.('homeline.ready', { wake: !!wakeAndLoadService, volumeHold: !!volumeService });
  const volumeHold = volumeService ? new CallVolumeHold({ volume: volumeService, logger, clock, scheduler }) : null;
  return new CallLeaseService({ deviceService, wakeAndLoadService, logger, clock, scheduler, volumeHold,
    identityIssuer: new SecureHomelineIdentityIssuer() });
}
