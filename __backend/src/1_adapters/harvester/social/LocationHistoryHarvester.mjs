import moment from 'moment-timezone';
import { IHarvester, HarvesterCategory } from '#apps/harvester/ports/IHarvester.mjs';

const SOURCE = 'location-waypoints';

export class LocationHistoryHarvester extends IHarvester {
  #pending = new Map();

  constructor({ readLocationHistory, load, save, timezoneFor = () => 'UTC', now = () => new Date() }) {
    super();
    Object.assign(this, { readLocationHistory, load, save, timezoneFor, now });
  }

  get serviceId() { return 'location-history'; }
  get category() { return HarvesterCategory.SOCIAL; }
  getStatus() { return { harvesting: this.#pending.size > 0 }; }

  async harvest(username, options = {}) {
    const previous = this.#pending.get(username);
    const pending = (previous?.catch(() => {}) ?? Promise.resolve())
      .then(() => this.#harvest(username, options));
    this.#pending.set(username, pending);
    try {
      return await pending;
    } finally {
      if (this.#pending.get(username) === pending) this.#pending.delete(username);
    }
  }

  async #harvest(username, { days = 30 }) {
    if (!Number.isSafeInteger(days) || days < 1) throw new Error('Invalid location history lookback');
    const timezone = this.timezoneFor(username);
    const now = moment(this.now()).tz(timezone);
    const from = now.clone().startOf('day').subtract(days - 1, 'days').toISOString();
    const to = now.toISOString();
    const result = await this.readLocationHistory({ username, from, to, includeRoutes: false });
    if (result.kind === 'unconfigured') return { count: 0, status: 'skipped', reason: 'unconfigured' };
    if (result.kind !== 'ok') return { count: 0, status: 'error', error: 'Location history unavailable' };

    const existing = await this.load(username, SOURCE) ?? [];
    if (!Array.isArray(existing)) throw new Error('Invalid saved location history');
    const current = new Map(result.waypoints.map(waypoint => [
      waypoint.id, { ...waypoint, sourceKey: result.sourceKey, timezone },
    ]));
    const retained = existing.filter(waypoint => waypoint.sourceKey !== result.sourceKey ||
      (!current.has(waypoint.id) && (waypoint.departureAt <= from || waypoint.arrivalAt >= to)));
    await this.save(username, SOURCE, [...retained, ...current.values()]);
    return { count: current.size, status: 'success', stats: { total: retained.length + current.size } };
  }
}
