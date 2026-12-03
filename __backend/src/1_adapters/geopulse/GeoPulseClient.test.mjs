import { expect, it, vi } from 'vitest';
import { createLocationReader } from './registration.mjs';

const query = {
  username: 'member', from: '2026-06-01T00:00:00.000Z', to: '2026-06-02T00:00:00.000Z',
  includeRoutes: true,
};
const point = { timestamp: '2026-06-01T06:00:00Z', latitude: 47, longitude: -122 };
const timeline = {
  userId: 'source-account', staysCount: 1,
  stays: [{ ...point, id: 123, locationName: 'Library', stayDuration: 3600 }],
};
const getUserAuth = () => ({ url: 'https://location.example', token: 'example-key' });

it('normalizes stays and preserves disjoint path segments', async () => {
  const get = vi.fn()
    .mockResolvedValueOnce({ data: timeline })
    .mockResolvedValueOnce({ data: { segments: [[point], [{ ...point, timestamp: '2026-06-01T08:00:00Z' }]] } });
  const read = createLocationReader({ getUserAuth, httpClient: { get } });
  const result = await read(query);
  expect(result.kind).toBe('ok');
  expect(result.waypoints).toEqual([{
    id: '123', placeName: 'Library', arrivalAt: '2026-06-01T06:00:00.000Z',
    departureAt: '2026-06-01T07:00:00.000Z', latitude: 47, longitude: -122,
  }]);
  expect(result.routes.map(segment => segment.length)).toEqual([1, 1]);
});

it('rejects incomplete reads and skips path lookups for harvesting', async () => {
  const get = vi.fn().mockResolvedValue({ data: { ...timeline, staysCount: 2 } });
  const read = createLocationReader({ getUserAuth, httpClient: { get } });
  expect(await read({ ...query, includeRoutes: false })).toEqual({ kind: 'unavailable' });
  expect(get).toHaveBeenCalledTimes(1);
});
