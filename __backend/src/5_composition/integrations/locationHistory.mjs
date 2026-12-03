import { createLocationReader } from '../../1_adapters/geopulse/registration.mjs';
import { createSavedWaypointsReader } from '../../../../__capabilities/lifelog/server/composition.mjs';

const registrations = [createLocationReader];

export function createLocationHistory({ httpClient, getUserAuth, load, save, timezoneFor }) {
  const readers = registrations.map(register => register({ httpClient, getUserAuth }));
  return {
    async readLocationHistory(query) {
      for (const read of readers) {
        const result = await read(query);
        if (result.kind !== 'unconfigured') return result;
      }
      return { kind: 'unconfigured' };
    },
    readSavedWaypoints: createSavedWaypointsReader({ load }),
    load,
    save,
    timezoneFor,
  };
}
