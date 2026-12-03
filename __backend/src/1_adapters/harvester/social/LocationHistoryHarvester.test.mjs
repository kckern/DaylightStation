import { expect, it, vi } from 'vitest';
import { LocationHistoryHarvester } from './LocationHistoryHarvester.mjs';

const waypoint = { id: '1', arrivalAt: '2026-06-01T06:00:00.000Z', departureAt: '2026-06-01T07:00:00.000Z' };

it('reconciles the current account and leaves prior account history intact', async () => {
  const save = vi.fn();
  const read = vi.fn().mockResolvedValueOnce({
    kind: 'ok', sourceKey: 'new', waypoints: [waypoint],
  }).mockResolvedValueOnce({ kind: 'unavailable' });
  const harvester = new LocationHistoryHarvester({
    readLocationHistory: read,
    load: () => [{ ...waypoint, sourceKey: 'old' }, { ...waypoint, sourceKey: 'new', id: 'deleted' }],
    save, now: () => new Date('2026-06-02T12:00:00Z'),
  });
  await harvester.harvest('member');
  expect(save).toHaveBeenCalledWith('member', 'location-waypoints', [
    { ...waypoint, sourceKey: 'old' }, { ...waypoint, sourceKey: 'new', timezone: 'UTC' },
  ]);
  await harvester.harvest('member');
  expect(save).toHaveBeenCalledTimes(1);
});
