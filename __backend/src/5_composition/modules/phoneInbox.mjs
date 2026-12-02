/**
 * Shared PhoneInboxService singleton. The device factory's phone-inbox content
 * adapter queues commands into it and the device API's long-poll and ack routes read
 * and answer from it; both must be the same instance. Mirrors volumeBoost.mjs.
 *
 * @module 5_composition/modules/phoneInbox
 */
import { PhoneInboxService } from '#apps/devices/services/PhoneInboxService.mjs';
import { NodeApplicationScheduler } from '#adapters/scheduling/NodeApplicationScheduler.mjs';
import { createHash, timingSafeEqual } from 'node:crypto';

/** @type {PhoneInboxService | null} */
let instance = null;

/** @param {{logger?:Object}} [opts] used only on first construction. */
export function getPhoneInboxService({ logger } = {}) {
  if (!instance) instance = new PhoneInboxService({ scheduler: new NodeApplicationScheduler(), ...(logger ? { logger } : {}) });
  return instance;
}

/**
 * The inbox's token check: true when the presented token is the device's own, else a
 * reason ("no_token_configured" when the household holds none for it). Compared in
 * constant time over digests, so neither the length nor the content leaks. On a miss
 * the token is asked for again with `fresh` (at most once a minute per device): see
 * createHouseholdTokenLookup for what that re-reads. Never logs either token.
 * @param {{tokenFor:(deviceId:string, opts?:{fresh?:boolean})=>string, now?:()=>number, logger?:Object}} deps
 */
export function createDeviceTokenCheck({ tokenFor, now = () => Date.now(), logger = null }) {
  const digest = (v) => createHash('sha256').update(String(v)).digest();
  const lastFresh = new Map();
  const matches = (expected, presented) => !!expected && timingSafeEqual(digest(expected), digest(presented));
  return (deviceId, presented) => {
    if (typeof presented !== 'string' || !presented) return 'no_token';
    let expected = tokenFor(deviceId);
    if (matches(expected, presented)) return true;
    const at = now();
    if (at - (lastFresh.get(deviceId) ?? -Infinity) >= 60_000) {
      lastFresh.set(deviceId, at);
      expected = tokenFor(deviceId, { fresh: true });
      logger?.info?.('phone-inbox.token.reloaded', { deviceId, configured: !!expected });
      if (matches(expected, presented)) return true;
    }
    return expected ? 'wrong_token' : 'no_token_configured';
  };
}

/**
 * The token the household holds for a device, for createDeviceTokenCheck.
 *
 * `fresh` (a miss, at most once a minute per device) asks the secrets source again:
 *   - an entry served from Infisical starts a refresh there (single-flight, at most
 *     once per 30 s per name) and answers with the value in effect now; the next
 *     request sees the refreshed value. The YAML is never read for it, so a token
 *     rotated in Infisical leaves the old YAML token refused.
 *   - anything else is re-read from its YAML file, as before.
 * @param {{configService:Object, readFresh:(ref:string)=>Object|null, authRefFor:(deviceId:string)=>string}} deps
 */
export function createHouseholdTokenLookup({ configService, readFresh, authRefFor }) {
  return (deviceId, { fresh = false } = {}) => {
    const ref = authRefFor(deviceId) || 'daylight-android';
    if (fresh) {
      const refresh = configService.refreshHouseholdAuth?.(ref);
      refresh?.catch?.(() => {});
      if (configService.householdAuthSource?.(ref) !== 'infisical') {
        const reread = readFresh?.(ref);
        if (reread) return reread?.[deviceId]?.token || '';
      }
    }
    return configService.getHouseholdAuth?.(ref)?.[deviceId]?.token || '';
  };
}

/** Test-only: reset the module singleton. */
export function _resetForTests() {
  instance = null;
}
