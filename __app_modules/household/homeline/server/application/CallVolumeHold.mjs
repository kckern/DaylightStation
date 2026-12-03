/**
 * The TV's volume around a Home Line call, held by the server.
 *
 * When a call goes active the server reads the TV's level, keeps it, and ducks
 * the TV to 5. It puts that level back when the call ends, or when the TV page
 * has sent no heartbeat for 60 s, and confirms the restore with a read. 50 is
 * used only when the pre-call read failed. Holding this on the server means a
 * TV page that dies mid-call can no longer leave the TV at 5.
 *
 * One record per device:
 * - a restore always waits for the duck, so a call that ends before the duck
 *   write lands still ends on the pre-call level;
 * - a new call on a device whose restore is still in flight waits for it, and
 *   if that restore did not land (or an earlier hold was never released), the
 *   new call inherits the earlier pre-call level instead of reading 5;
 * - a release names its call, so a late release of an old call never restores
 *   over a newer one.
 *
 * Volume reads and writes go through the device fleet service (the same one
 * behind /api/v1/device/:id/volume), so caps and boosts still apply.
 *
 * Across a backend restart: each ducked record {deviceId, preCallVolume,
 * callId, heldAt} is also written to an optional durable store and deleted
 * when its restore is confirmed. The call itself cannot survive a restart (its
 * lease lives only in memory), so a record still in the store at boot belongs
 * to a call that is already gone: the constructor loads it as an unconfirmed
 * hold and restoreLeftovers() puts its level back (reason 'boot-leftover').
 * A new call on that device follows the same rule as after an unconfirmed
 * restore: it waits for the boot restore and inherits the leftover level
 * rather than reading 5.
 */

export const HOMELINE_DUCK_LEVEL = 5;
export const HOMELINE_VOLUME_FALLBACK_LEVEL = 50;
export const HOMELINE_VOLUME_TOLERANCE = 2;
export const HOMELINE_VOLUME_HEARTBEAT_LOSS_MS = 60_000;

// Writes come from here, not the deprecated HTTP route: no route warning.
const IN_PROCESS = Object.freeze({ viaLegacyRoute: false });
const nearDuck = level => Number.isFinite(level) && Math.abs(level - HOMELINE_DUCK_LEVEL) <= HOMELINE_VOLUME_TOLERANCE;

export class CallVolumeHold {
  #volume; #logger; #clock; #scheduler; #store;
  #records = new Map();

  /**
   * @param {object} deps
   * @param {{list:Function, put:Function, remove:Function}} [deps.store] durable held
   *   records (sync); without one a restart mid-call loses the hold.
   */
  constructor({ volume, logger = console, clock, scheduler, store = null } = {}) {
    if (!volume?.volumeState || !volume?.volume || !clock?.now || !scheduler?.after) {
      throw new Error('CallVolumeHold requires volume, clock, and scheduler');
    }
    this.#volume = volume;
    this.#logger = logger;
    this.#clock = clock;
    this.#scheduler = scheduler;
    this.#store = store;
    this.#loadLeftovers();
  }

  /**
   * Put back the level of every hold a previous process left behind. The
   * calls they belonged to ended with that process. Resolves when every
   * leftover's restore has landed or failed.
   */
  restoreLeftovers() {
    const leftovers = [...this.#records.values()].filter(record => record.leftover && record.state === 'holding');
    if (leftovers.length) this.#logger.info?.('homeline.volume.leftovers', { count: leftovers.length,
      deviceIds: leftovers.map(record => record.deviceId) });
    return Promise.all(leftovers.map(record =>
      this.release({ deviceId: record.deviceId, callId: record.callId, reason: 'boot-leftover' })));
  }

  /** The current hold on a device, or null. */
  held(deviceId) {
    const record = this.#records.get(deviceId);
    if (!record || record.state === 'unsupported') return null;
    return { deviceId, preCallVolume: record.preCallVolume, callId: record.callId };
  }

  /** Read the pre-call level and duck to 5. Idempotent for the same call. */
  hold({ deviceId, callId }) {
    const previous = this.#records.get(deviceId);
    if (previous?.callId === callId) return previous.ducking;
    // The record exists before any await, so a release that arrives while the
    // read or the duck is in flight finds it and waits for it.
    const record = { deviceId, callId, preCallVolume: null, state: 'holding', ducked: false,
      ducking: null, restoring: null, lastHeartbeatAt: this.#clock.now(), cancelWatchdog: null };
    this.#records.set(deviceId, record);
    if (previous) previous.cancelWatchdog?.();
    record.ducking = this.#duck(record, previous).catch(error => {
      this.#logger.warn?.('homeline.volume.duck_failed', { deviceId, callId, error: error.message });
    });
    return record.ducking;
  }

  /** A sign of life from the TV page in this call. */
  heartbeat({ deviceId, callId }) {
    const record = this.#records.get(deviceId);
    if (!record || record.callId !== callId || record.state !== 'holding') return;
    record.lastHeartbeatAt = this.#clock.now();
  }

  /** Put the pre-call level back. A release for another (older) call is ignored. */
  release({ deviceId, callId, reason = 'ended' }) {
    const record = this.#records.get(deviceId);
    if (!record || record.callId !== callId) return Promise.resolve();
    if (record.restoring) return record.restoring;
    record.state = 'restoring';
    record.cancelWatchdog?.();
    record.restoring = this.#restore(record, reason).catch(error => {
      this.#logger.warn?.('homeline.volume.restore_failed', { deviceId, callId, reason, error: error.message });
    });
    return record.restoring;
  }

  // Loaded before any call can start, so a new hold always finds a leftover.
  #loadLeftovers() {
    if (!this.#store) return;
    let stored = [];
    try { stored = this.#store.list() ?? []; } catch (error) {
      this.#logger.warn?.('homeline.volume.store_failed', { op: 'list', error: error.message });
      return;
    }
    for (const entry of stored) {
      if (!entry?.deviceId || !entry.callId || this.#records.has(entry.deviceId)) continue;
      const preCallVolume = Number.isFinite(Number(entry.preCallVolume)) && entry.preCallVolume !== null
        ? Number(entry.preCallVolume) : null;
      this.#records.set(entry.deviceId, { deviceId: entry.deviceId, callId: entry.callId, preCallVolume,
        state: 'holding', ducked: true, ducking: Promise.resolve(), restoring: null, leftover: true,
        heldAt: entry.heldAt ?? null, lastHeartbeatAt: this.#clock.now(), cancelWatchdog: null });
    }
  }

  #persist(record) {
    if (!this.#store) return;
    try {
      this.#store.put({ deviceId: record.deviceId, preCallVolume: record.preCallVolume,
        callId: record.callId, heldAt: this.#clock.now() });
    } catch (error) {
      this.#logger.warn?.('homeline.volume.store_failed', { op: 'put', deviceId: record.deviceId,
        callId: record.callId, error: error.message });
    }
  }

  #unpersist(record) {
    if (!this.#store) return;
    try { this.#store.remove({ deviceId: record.deviceId, callId: record.callId }); } catch (error) {
      this.#logger.warn?.('homeline.volume.store_failed', { op: 'remove', deviceId: record.deviceId,
        callId: record.callId, error: error.message });
    }
  }

  async #duck(record, previous) {
    const { deviceId, callId } = record;
    // A previous call's restore must land before this call reads or ducks.
    if (previous?.ducking) await previous.ducking;
    if (previous?.restoring) await previous.restoring;
    const inherited = previous && previous.confirmed !== true && previous.state !== 'unsupported'
      ? previous.preCallVolume : null;

    let reading = null; let source = 'read';
    try {
      const state = await this.#volume.volumeState(deviceId);
      if (state?.kind === 'unsupported' || state?.kind === 'not_found') {
        record.state = 'unsupported';
        this.#logger.debug?.('homeline.volume.unsupported', { deviceId, callId, kind: state.kind });
        return;
      }
      const level = Number(state?.result?.level);
      if (Number.isFinite(level)) reading = level;
      else this.#logger.warn?.('homeline.volume.read_failed', { deviceId, callId, error: 'no level in reading' });
    } catch (error) {
      this.#logger.warn?.('homeline.volume.read_failed', { deviceId, callId, error: error.message });
    }
    // Never take the ducked 5 as the pre-call level: an earlier call's restore
    // that did not land (or a hold that was never released) left it there.
    if (inherited !== null && (reading === null || nearDuck(reading))) {
      reading = inherited; source = 'inherited';
    }
    record.preCallVolume = reading;
    if (reading === null) source = 'unknown';

    if (record.state !== 'holding') return; // released before the duck: leave the TV alone
    record.ducked = true;
    // Durable before the duck write: a restart after the write must still find it.
    this.#persist(record);
    this.#armWatchdog(record);
    this.#logger.info?.('homeline.volume.held', { deviceId, callId, preCallVolume: reading,
      duckLevel: HOMELINE_DUCK_LEVEL, source });
    try {
      const written = await this.#volume.volume(deviceId, HOMELINE_DUCK_LEVEL, IN_PROCESS);
      if (written?.result?.ok === false) throw new Error(written.result.error || 'duck write refused');
    } catch (error) {
      this.#logger.warn?.('homeline.volume.duck_failed', { deviceId, callId, error: error.message });
    }
  }

  async #restore(record, reason) {
    const { deviceId, callId } = record;
    await record.ducking; // the restore always lands after the duck write
    if (!record.ducked) { this.#forget(record, true); return; } // never ducked: nothing to put back
    const requested = record.preCallVolume ?? HOMELINE_VOLUME_FALLBACK_LEVEL;
    // A pre-call level above the everyday cap (a boost that lapsed mid-call)
    // comes back at the cap: confirm against what was applied, not what was asked.
    let to = requested; let capped = false;
    let error = null;
    try {
      const written = await this.#volume.volume(deviceId, requested, IN_PROCESS);
      if (written?.result?.ok === false) error = written.result.error || 'restore write refused';
      else if (written?.kind && written.kind !== 'ok') error = `restore write ${written.kind}`;
      else {
        const applied = written?.result?.capped ? Number(written.result.level)
          : written?.capped ? Number(written.level) : NaN;
        if (Number.isFinite(applied) && applied !== requested) { to = applied; capped = true; }
      }
    } catch (thrown) { error = thrown.message; }

    let readLevel = null;
    if (!error) {
      try {
        const state = await this.#volume.volumeState(deviceId);
        readLevel = Number(state?.result?.level);
        if (!Number.isFinite(readLevel)) { readLevel = null; error = 'no level in confirming read'; }
        else if (Math.abs(readLevel - to) > HOMELINE_VOLUME_TOLERANCE) error = 'confirming read disagrees';
      } catch (thrown) { error = `confirming read failed: ${thrown.message}`; }
    }

    if (error) {
      this.#logger.warn?.('homeline.volume.restore_failed', { deviceId, callId, from: HOMELINE_DUCK_LEVEL,
        to, readLevel, reason, error, ...(capped && { requested, capped }) });
      this.#forget(record, false);
      return;
    }
    this.#logger.info?.('homeline.volume.restored', { deviceId, callId, from: HOMELINE_DUCK_LEVEL,
      to, readLevel, confirmed: true, reason, ...(capped && { requested, capped }) });
    this.#forget(record, true);
  }

  // A confirmed restore drops the record. An unconfirmed one keeps it, so the
  // next call on this device can inherit the true pre-call level.
  #forget(record, confirmed) {
    record.confirmed = confirmed;
    record.state = 'released';
    if (confirmed && record.ducked) this.#unpersist(record);
    if (confirmed && this.#records.get(record.deviceId) === record) this.#records.delete(record.deviceId);
  }

  #armWatchdog(record) {
    record.cancelWatchdog?.();
    const due = record.lastHeartbeatAt + HOMELINE_VOLUME_HEARTBEAT_LOSS_MS;
    record.cancelWatchdog = this.#scheduler.after(Math.max(0, due - this.#clock.now()), () => {
      if (record.state !== 'holding' || this.#records.get(record.deviceId) !== record) return;
      if (this.#clock.now() - record.lastHeartbeatAt >= HOMELINE_VOLUME_HEARTBEAT_LOSS_MS) {
        void this.release({ deviceId: record.deviceId, callId: record.callId, reason: 'tv_heartbeat_lost' });
        return;
      }
      this.#armWatchdog(record); // a heartbeat came in: wait out the rest of the window
    });
  }
}

export default CallVolumeHold;
