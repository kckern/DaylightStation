import { YamlHomelineVolumeHoldStore } from './adapters/YamlHomelineVolumeHoldStore.mjs';
import { CallLeaseService } from './application/CallLeaseService.mjs';
import { CallVolumeHold } from './application/CallVolumeHold.mjs';
import { SecureHomelineIdentityIssuer } from './adapters/SecureHomelineIdentityIssuer.mjs';
/**
 * @param {object} deps
 * @param {{volumeState:Function, volume:Function}} [deps.volumeService] the device fleet
 *   service behind /api/v1/device/:id/volume; when given, the server holds the TV volume
 *   around a call (duck to 5, restore on end or TV heartbeat loss).
 * @param {{list:Function, put:Function, remove:Function}} [deps.volumeHoldStore] durable
 *   held records (YamlHomelineVolumeHoldStore); a hold left by the previous process is
 *   restored at boot.
 */
export function createHomelineLease({ deviceService, wakeAndLoadService, volumeService = null, volumeHoldStore = null, logger, clock, scheduler }) {
  // Event-driven module: a boot line tells an idle week from one it never started.
  logger?.info?.('homeline.ready', { wake: !!wakeAndLoadService, volumeHold: !!volumeService, durableHold: !!volumeHoldStore });
  const volumeHold = volumeService
    ? new CallVolumeHold({ volume: volumeService, logger, clock, scheduler, store: volumeHoldStore })
    : null;
  // No call survives a restart (leases live in memory), so any held record on
  // disk belongs to a call that is gone: put its level back now.
  void volumeHold?.restoreLeftovers();
  return new CallLeaseService({ deviceService, wakeAndLoadService, logger, clock, scheduler, volumeHold,
    identityIssuer: new SecureHomelineIdentityIssuer() });
}

export function createHomelineVolumeHoldStore({ configService }) {
  return new YamlHomelineVolumeHoldStore({ configService });
}
