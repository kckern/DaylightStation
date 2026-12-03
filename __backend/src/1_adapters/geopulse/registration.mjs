import { GeoPulseClient } from './GeoPulseClient.mjs';

export function createLocationReader(dependencies) {
  const client = new GeoPulseClient(dependencies);
  return query => client.read(query);
}
