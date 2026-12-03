import { expect, it } from 'vitest';
import { locationWaypointsExtractor } from './LocationWaypointsExtractor.mjs';

it('shows the portion of an overnight waypoint in each local day', () => {
  const waypoints = [{
    id: '1', timezone: 'America/Los_Angeles', placeName: 'Home',
    arrivalAt: '2026-06-02T06:30:00.000Z', departureAt: '2026-06-02T08:00:00.000Z',
  }];
  expect(locationWaypointsExtractor.extractForDate(waypoints, '2026-06-01')[0].durationSeconds).toBe(1800);
  expect(locationWaypointsExtractor.extractForDate(waypoints, '2026-06-02')[0].durationSeconds).toBe(3600);
  expect(locationWaypointsExtractor.extractForDate(waypoints, '2026-06-03')).toBeNull();
});
