/**
 * @typedef {{ at: string, latitude: number, longitude: number }} RoutePoint
 * @typedef {{ id: string, placeName: string, arrivalAt: string, departureAt: string,
 * latitude: number, longitude: number }} Waypoint
 * @typedef {{ username: string, from: string, to: string, includeRoutes: boolean }} LocationWindow
 * @typedef {{ kind: 'ok', sourceKey: string, waypoints: Waypoint[], routes: RoutePoint[][] }
 * | { kind: 'unconfigured' | 'unavailable' }} LocationHistoryResult
 * @typedef {(query: LocationWindow) => Promise<LocationHistoryResult>} ReadLocationHistory
 *
 * Windows use ISO UTC instants and include the start but exclude the end.
 * Waypoints may overlap either boundary. Each route contains continuous observations.
 * The opaque source key identifies the account partition for historical reconciliation.
 */

export class LocationHistoryReader {
  /** @type {ReadLocationHistory} */
  async read(_query) {
    throw new Error('LocationHistoryReader.read must be implemented');
  }
}
