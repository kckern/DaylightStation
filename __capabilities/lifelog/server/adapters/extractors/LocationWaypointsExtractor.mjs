import moment from 'moment-timezone';
import { ILifelogExtractor, ExtractorCategory } from '../../application/ports/ILifelogExtractor.mjs';

export class LocationWaypointsExtractor extends ILifelogExtractor {
  get source() { return 'location-waypoints'; }
  get filename() { return this.source; }
  get category() { return ExtractorCategory.SOCIAL; }

  extractForDate(data, date) {
    if (!Array.isArray(data)) return null;
    const entries = data.flatMap(waypoint => {
      const timezone = waypoint.timezone || 'UTC';
      const start = moment.tz(date, 'YYYY-MM-DD', timezone);
      const end = start.clone().add(1, 'day');
      const arrival = moment.tz(waypoint.arrivalAt, timezone);
      const departure = moment.tz(waypoint.departureAt, timezone);
      const durationSeconds = (Math.min(end, departure) - Math.max(start, arrival)) / 1000;
      if (!(durationSeconds > 0)) return [];
      const { id, placeName, arrivalAt, departureAt, latitude, longitude } = waypoint;
      return [{
        id, placeName, arrivalAt, departureAt, latitude, longitude, durationSeconds,
        time: arrival.format('h:mm A'),
      }];
    });
    entries.sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt));
    return entries.length ? entries : null;
  }

  summarize(entries) {
    return entries?.map(entry => `${entry.time}: ${entry.placeName}`).join('\n') || null;
  }
}

export const locationWaypointsExtractor = new LocationWaypointsExtractor();
