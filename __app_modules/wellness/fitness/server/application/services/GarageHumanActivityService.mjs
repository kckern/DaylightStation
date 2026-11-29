/**
 * Mirrors the garage kiosk's human activity into the Home Assistant shutdown guard.
 *
 * The kiosk reports every ~40 s. Until 2026-11-28 each report re-wrote the
 * boolean and logged it (14K identical `turn_off` calls and 9K `synced` lines a
 * week). Now an unchanged value is written again only once REASSERT_MS has
 * passed — the guard still recovers within minutes if Home Assistant restarts
 * or someone flips it by hand — and only a change is logged at info.
 */
const REASSERT_MS = 10 * 60 * 1000;

export class GarageHumanActivityService {
  constructor({ gateway, logger, now = Date.now } = {}) {
    this.gateway = gateway;
    this.logger = logger;
    this.now = now;
    /** { active, at } of the last successful write */
    this.lastWrite = null;
  }

  async update({ deviceId, emulationOpen, hrSessionActive } = {}) {
    if (deviceId !== 'garage-tv' || typeof emulationOpen !== 'boolean' || typeof hrSessionActive !== 'boolean') {
      return { ok: false, reason: 'invalid_device' };
    }
    if (!this.gateway?.callService) return { ok: false, reason: 'ha_unavailable' };

    const active = emulationOpen || hrSessionActive;
    const now = this.now();
    const changed = this.lastWrite?.active !== active;
    if (!changed && now - this.lastWrite.at < REASSERT_MS) return { ok: true, active };

    const result = await this.gateway.callService('input_boolean', active ? 'turn_on' : 'turn_off', {
      entity_id: 'input_boolean.garage_human_activity',
    });
    if (!result?.ok) {
      this.lastWrite = null; // retry on the next report
      this.logger?.warn?.('fitness.garage_human_activity.sync_failed', { active, error: result?.error ?? null });
      return { ok: false, reason: 'ha_error' };
    }
    this.lastWrite = { active, at: now };
    this.logger?.[changed ? 'info' : 'debug']?.('fitness.garage_human_activity.synced', {
      active, emulationOpen, hrSessionActive, reassert: !changed,
    });
    return { ok: true, active };
  }
}
