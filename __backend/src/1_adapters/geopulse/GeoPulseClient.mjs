import { createHash } from 'node:crypto';
import { LocationHistoryReader } from '../../../../__app_modules/personal/life/server/application/ports/LocationHistoryReader.mjs';

function normalizePoint(point) {
  const { latitude, longitude, timestamp } = point;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new Error('Invalid coordinates');
  return { at: new Date(timestamp).toISOString(), latitude, longitude };
}

function normalizeStay(stay) {
  const { at, latitude, longitude } = normalizePoint(stay);
  if (stay.id == null || !Number.isFinite(stay.stayDuration) || stay.stayDuration < 0) {
    throw new Error('Invalid stay');
  }
  return {
    id: String(stay.id), placeName: stay.locationName || 'Unknown place', arrivalAt: at,
    departureAt: new Date(Date.parse(at) + stay.stayDuration * 1000).toISOString(),
    latitude, longitude,
  };
}

export class GeoPulseClient extends LocationHistoryReader {
  constructor({ getUserAuth, httpClient }) {
    super();
    this.getUserAuth = getUserAuth;
    this.httpClient = httpClient;
  }

  async read({ username, from, to, includeRoutes }) {
    try {
      const auth = await this.getUserAuth('geopulse', username);
      if (!auth?.url || !auth?.token) return { kind: 'unconfigured' };
      const base = new URL(auth.url);
      if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
        return { kind: 'unavailable' };
      }

      const get = async path => {
        const response = await this.httpClient.get(new URL(path, base).href, {
          headers: { 'X-API-Key': auth.token },
          params: { from, to: new Date(Date.parse(to) - 1).toISOString() },
          timeout: 7000,
          maxRedirects: 0,
        });
        return response.data;
      };

      const [timeline, path] = await Promise.all([
        get('/api/v1/timeline'),
        includeRoutes ? get('/api/v1/gps/points/path') : { segments: [] },
      ]);
      if (!timeline.userId || !Array.isArray(timeline.stays) ||
          timeline.staysCount !== timeline.stays.length || !Array.isArray(path.segments)) {
        return { kind: 'unavailable' };
      }
      const sourceKey = createHash('sha256').update(JSON.stringify([
        'geopulse', base.origin, timeline.userId,
      ])).digest('hex');
      const waypoints = timeline.stays.map(normalizeStay)
        .filter(stay => stay.arrivalAt < to && stay.departureAt > from)
        .sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt));
      const routes = path.segments.map(segment => segment.map(normalizePoint));
      return { kind: 'ok', sourceKey, waypoints, routes };
    } catch {
      return { kind: 'unavailable' };
    }
  }
}
